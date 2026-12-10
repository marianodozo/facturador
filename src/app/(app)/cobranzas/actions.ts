"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { registrarAuditoria, requerirPermiso } from "@/lib/auth";
import { redondear } from "@/lib/fiscal";
import { imputarAutomatico, validarImputaciones, type Imputacion } from "@/lib/cobranzas";
import { cargosPendientes } from "@/lib/cobranzas-datos";
import { mensajeDeError } from "@/lib/validaciones";

export type EstadoForm = { error?: string; ok?: string };

const esquema = z.object({
  clienteId: z.string().min(1, "Falta el cliente"),
  fecha: z.string().min(1, "La fecha del cobro es obligatoria"),
  medio: z.enum(["TRANSFERENCIA", "EFECTIVO", "CHEQUE", "DEBITO_AUTOMATICO", "TARJETA", "OTRO"]),
  importe: z.coerce
    .number("El importe tiene que ser un número")
    .positive("El importe del cobro tiene que ser mayor a cero"),
  referencia: z.string().trim().optional(),
  notas: z.string().trim().optional(),
  modo: z.enum(["AUTOMATICO", "MANUAL"]),
});

/**
 * Registra un cobro y lo imputa a las facturas del cliente.
 *
 * En modo automático se aplica a las facturas más viejas primero. En modo
 * manual vienen los importes por comprobante en campos `imp_<id>`. Lo que
 * sobra en cualquiera de los dos casos queda como saldo a cuenta.
 */
export async function registrarCobro(_prev: EstadoForm, formData: FormData): Promise<EstadoForm> {
  const sesion = await requerirPermiso("cobranzas:escribir");

  const parsed = esquema.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) return { error: mensajeDeError(parsed.error) };
  const datos = parsed.data;

  const fecha = new Date(`${datos.fecha}T00:00:00`);
  if (Number.isNaN(fecha.getTime())) return { error: "La fecha del cobro no es válida" };

  const cliente = await prisma.cliente.findUnique({
    where: { id: datos.clienteId },
    select: { id: true, razonSocial: true, moneda: true },
  });
  if (!cliente) return { error: "El cliente no existe" };

  const pendientes = await cargosPendientes(datos.clienteId);

  let imputaciones: Imputacion[];
  if (datos.modo === "AUTOMATICO") {
    imputaciones = imputarAutomatico(pendientes, datos.importe);
  } else {
    imputaciones = [];
    for (const c of pendientes) {
      const bruto = formData.get(`imp_${c.id}`);
      const n = Number(String(bruto ?? "").replace(",", "."));
      if (!bruto || !Number.isFinite(n) || n <= 0) continue;
      imputaciones.push({ comprobanteId: c.id, importe: redondear(n) });
    }
  }

  const problema = validarImputaciones(pendientes, imputaciones, datos.importe);
  if (problema) return { error: problema };

  const imputado = imputaciones.reduce((a, i) => a + i.importe, 0);

  const cobro = await prisma.cobro.create({
    data: {
      clienteId: cliente.id,
      fecha,
      medio: datos.medio,
      importe: datos.importe,
      moneda: cliente.moneda,
      referencia: datos.referencia || null,
      notas: datos.notas || null,
      createdById: sesion.sub,
      imputaciones: { create: imputaciones.map((i) => ({ comprobanteId: i.comprobanteId, importe: i.importe })) },
    },
  });

  await registrarAuditoria({
    usuarioId: sesion.sub,
    accion: "CREAR",
    entidad: "Cobro",
    entidadId: cobro.id,
    detalle: {
      cliente: cliente.razonSocial,
      importe: datos.importe,
      medio: datos.medio,
      imputaciones: imputaciones.length,
      aCuenta: redondear(datos.importe - imputado),
    },
  });

  revalidatePath("/cobranzas");
  revalidatePath(`/cobranzas/${cliente.id}`);
  revalidatePath("/comprobantes");
  revalidatePath("/");

  const sobrante = redondear(datos.importe - imputado);
  return {
    ok:
      sobrante > 0.01
        ? `Cobro registrado. Se imputaron ${imputaciones.length} comprobante(s) y quedaron $${sobrante.toLocaleString("es-AR")} a cuenta.`
        : `Cobro registrado e imputado a ${imputaciones.length} comprobante(s).`,
  };
}

/**
 * Anula un cobro.
 *
 * No se borra: queda registrado con su motivo y sus imputaciones, para poder
 * reconstruir qué se había aplicado. Deja de descontar deuda en el momento.
 */
export async function anularCobro(formData: FormData) {
  const sesion = await requerirPermiso("cobranzas:anular");
  const id = String(formData.get("cobroId"));
  const motivo = String(formData.get("motivo") ?? "").trim();

  const cobro = await prisma.cobro.findUniqueOrThrow({ where: { id } });
  if (cobro.anuladoAt) throw new Error("El cobro ya estaba anulado");

  await prisma.cobro.update({
    where: { id },
    data: {
      anuladoAt: new Date(),
      anuladoById: sesion.sub,
      motivoAnulacion: motivo || null,
    },
  });

  await registrarAuditoria({
    usuarioId: sesion.sub,
    accion: "ANULAR",
    entidad: "Cobro",
    entidadId: id,
    detalle: { motivo: motivo || null },
  });

  revalidatePath("/cobranzas");
  revalidatePath(`/cobranzas/${cobro.clienteId}`);
  revalidatePath("/comprobantes");
  revalidatePath("/");
}
