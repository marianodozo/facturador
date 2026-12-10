import "server-only";
import { addMonths, startOfMonth } from "date-fns";
import type { TipoComprobante } from "@prisma/client";
import { prisma, dec } from "@/lib/db";
import { NOMBRE_COMPROBANTE, esNotaCredito, formatearNumero, redondear } from "@/lib/fiscal";
import {
  type Cargo,
  type CargoConSaldo,
  type EstadoCobro,
  type Movimiento,
  type SaldoCliente,
  NOMBRE_MEDIO_PAGO,
  antiguedadVacia,
  diasPromedioDeCobro,
  resumirAntiguedad,
  saldoDeCliente,
  saldosDeCargos,
} from "@/lib/cobranzas";

/**
 * Las consultas de cobranzas. El cálculo está en `cobranzas.ts`, que es puro;
 * acá sólo se arman los datos que ese cálculo necesita.
 */

const NOTAS_CREDITO: TipoComprobante[] = ["NOTA_CREDITO_A", "NOTA_CREDITO_B", "NOTA_CREDITO_C"];

/** Comprobantes que generan deuda: facturas y notas de débito autorizadas. */
const DONDE_CARGO = {
  estado: "AUTORIZADO" as const,
  tipo: { notIn: NOTAS_CREDITO },
};

export interface EstadoCuentaCliente {
  clienteId: string;
  codigo: string;
  razonSocial: string;
  email: string | null;
  cargos: CargoConSaldo[];
  saldo: SaldoCliente;
}

/**
 * Estado de cuenta de todos los clientes, o de uno solo.
 *
 * Trae todo en cuatro consultas y agrupa en memoria. Con el volumen de este
 * sistema (decenas de clientes, cientos de comprobantes) es más barato que
 * una consulta por cliente, y mucho más fácil de seguir.
 */
export async function estadoDeCuenta(
  clienteId?: string,
  hoy: Date = new Date(),
): Promise<EstadoCuentaCliente[]> {
  const filtroCliente = clienteId ? { clienteId } : {};

  const comprobantes = await prisma.comprobante.findMany({
    where: { ...DONDE_CARGO, ...filtroCliente },
    select: {
      id: true,
      tipo: true,
      numero: true,
      fechaEmision: true,
      fechaVtoPago: true,
      importeTotal: true,
      clienteId: true,
      puntoVenta: { select: { numero: true } },
      cliente: { select: { codigo: true, razonSocial: true, emailFacturacion: true, email: true } },
    },
    orderBy: { fechaEmision: "asc" },
  });

  const ids = comprobantes.map((c) => c.id);

  const [notas, imputaciones, cobros] = await Promise.all([
    ids.length
      ? prisma.comprobante.groupBy({
          by: ["comprobanteAsociadoId"],
          where: {
            estado: "AUTORIZADO",
            tipo: { in: NOTAS_CREDITO },
            comprobanteAsociadoId: { in: ids },
          },
          _sum: { importeTotal: true },
        })
      : Promise.resolve([]),
    ids.length
      ? prisma.cobroImputacion.findMany({
          where: { comprobanteId: { in: ids }, cobro: { anuladoAt: null } },
          select: { comprobanteId: true, importe: true },
        })
      : Promise.resolve([]),
    prisma.cobro.findMany({
      where: { anuladoAt: null, ...filtroCliente },
      select: { clienteId: true, importe: true, imputaciones: { select: { importe: true } } },
    }),
  ]);

  const acreditadoPor = new Map(
    notas.map((n) => [n.comprobanteAsociadoId ?? "", dec(n._sum.importeTotal)]),
  );
  const imputadoPor = new Map<string, number>();
  for (const i of imputaciones) {
    imputadoPor.set(i.comprobanteId, redondear((imputadoPor.get(i.comprobanteId) ?? 0) + dec(i.importe)));
  }

  // Lo cobrado y no imputado queda a cuenta del cliente
  const aCuentaPor = new Map<string, number>();
  for (const c of cobros) {
    const imputado = c.imputaciones.reduce((a, i) => a + dec(i.importe), 0);
    const libre = dec(c.importe) - imputado;
    aCuentaPor.set(c.clienteId, redondear((aCuentaPor.get(c.clienteId) ?? 0) + libre));
  }

  const porCliente = new Map<string, EstadoCuentaCliente>();

  for (const c of comprobantes) {
    const cargo: Cargo = {
      id: c.id,
      tipo: c.tipo,
      ptoVta: c.puntoVenta.numero,
      numero: c.numero,
      fechaEmision: c.fechaEmision,
      fechaVtoPago: c.fechaVtoPago,
      importeTotal: dec(c.importeTotal),
      acreditado: acreditadoPor.get(c.id) ?? 0,
      imputado: imputadoPor.get(c.id) ?? 0,
    };

    const entrada = porCliente.get(c.clienteId);
    if (entrada) entrada.cargos.push(...saldosDeCargos([cargo], hoy));
    else {
      porCliente.set(c.clienteId, {
        clienteId: c.clienteId,
        codigo: c.cliente.codigo,
        razonSocial: c.cliente.razonSocial,
        email: c.cliente.emailFacturacion ?? c.cliente.email,
        cargos: saldosDeCargos([cargo], hoy),
        saldo: { pendiente: 0, aCuenta: 0, saldo: 0, antiguedad: antiguedadVacia() },
      });
    }
  }

  // Un cliente puede tener saldo a cuenta sin ninguna factura pendiente
  for (const [cid, aCuenta] of aCuentaPor) {
    if (porCliente.has(cid) || aCuenta <= 0.01) continue;
    const cli = await prisma.cliente.findUnique({
      where: { id: cid },
      select: { codigo: true, razonSocial: true, emailFacturacion: true, email: true },
    });
    if (!cli) continue;
    porCliente.set(cid, {
      clienteId: cid,
      codigo: cli.codigo,
      razonSocial: cli.razonSocial,
      email: cli.emailFacturacion ?? cli.email,
      cargos: [],
      saldo: { pendiente: 0, aCuenta: 0, saldo: 0, antiguedad: antiguedadVacia() },
    });
  }

  for (const e of porCliente.values()) {
    e.saldo = saldoDeCliente(e.cargos, aCuentaPor.get(e.clienteId) ?? 0);
  }

  return [...porCliente.values()].sort((a, b) => b.saldo.saldo - a.saldo.saldo);
}

/** Los cargos con saldo de un cliente, para imputar un cobro. */
export async function cargosPendientes(clienteId: string): Promise<CargoConSaldo[]> {
  const [cuenta] = await estadoDeCuenta(clienteId);
  if (!cuenta) return [];
  return cuenta.cargos
    .filter((c) => c.saldo > 0.01)
    .sort(
      (a, b) =>
        (a.fechaVtoPago ?? a.fechaEmision).getTime() - (b.fechaVtoPago ?? b.fechaEmision).getTime(),
    );
}

/** Movimientos de la cuenta corriente de un cliente, con su saldo corriente. */
export async function movimientosDeCliente(clienteId: string): Promise<Movimiento[]> {
  const [comprobantes, cobros] = await Promise.all([
    prisma.comprobante.findMany({
      where: { clienteId, estado: "AUTORIZADO" },
      select: {
        id: true,
        tipo: true,
        numero: true,
        fechaEmision: true,
        importeTotal: true,
        puntoVenta: { select: { numero: true } },
      },
      orderBy: { fechaEmision: "asc" },
    }),
    prisma.cobro.findMany({
      where: { clienteId },
      select: {
        id: true,
        fecha: true,
        importe: true,
        medio: true,
        referencia: true,
        anuladoAt: true,
      },
      orderBy: { fecha: "asc" },
    }),
  ]);

  const movs: Movimiento[] = comprobantes.map((c) => ({
    id: c.id,
    tipoMovimiento: "COMPROBANTE",
    fecha: c.fechaEmision,
    detalle: `${NOMBRE_COMPROBANTE[c.tipo]} ${formatearNumero(c.puntoVenta.numero, c.numero)}`,
    importe: esNotaCredito(c.tipo) ? -dec(c.importeTotal) : dec(c.importeTotal),
    href: `/comprobantes/${c.id}`,
  }));

  for (const c of cobros) {
    movs.push({
      id: c.id,
      tipoMovimiento: "COBRO",
      fecha: c.fecha,
      detalle: `Cobro — ${NOMBRE_MEDIO_PAGO[c.medio]}${c.referencia ? ` ${c.referencia}` : ""}`,
      importe: -dec(c.importe),
      anulado: !!c.anuladoAt,
    });
  }

  return movs;
}

/** Los cobros de un cliente con el detalle de a qué se imputaron. */
export async function cobrosDeCliente(clienteId: string) {
  return prisma.cobro.findMany({
    where: { clienteId },
    include: {
      createdBy: { select: { nombre: true } },
      imputaciones: {
        include: {
          comprobante: {
            select: { id: true, tipo: true, numero: true, puntoVenta: { select: { numero: true } } },
          },
        },
      },
    },
    orderBy: { fecha: "desc" },
  });
}

/**
 * Estado de cobro de una lista de comprobantes, para el listado.
 *
 * Dos consultas agregadas, sin traer los cobros enteros. Devuelve sólo los
 * comprobantes que generan deuda; para una nota de crédito no aplica.
 */
export async function estadoDeCobroDe(
  comprobantes: { id: string; tipo: TipoComprobante; estado: string; importeTotal: unknown }[],
): Promise<Map<string, { saldo: number; estado: EstadoCobro }>> {
  const ids = comprobantes
    .filter((c) => c.estado === "AUTORIZADO" && !esNotaCredito(c.tipo))
    .map((c) => c.id);
  const out = new Map<string, { saldo: number; estado: EstadoCobro }>();
  if (!ids.length) return out;

  const [notas, imputaciones] = await Promise.all([
    prisma.comprobante.groupBy({
      by: ["comprobanteAsociadoId"],
      where: {
        estado: "AUTORIZADO",
        tipo: { in: NOTAS_CREDITO },
        comprobanteAsociadoId: { in: ids },
      },
      _sum: { importeTotal: true },
    }),
    prisma.cobroImputacion.findMany({
      where: { comprobanteId: { in: ids }, cobro: { anuladoAt: null } },
      select: { comprobanteId: true, importe: true },
    }),
  ]);

  const acreditadoPor = new Map(
    notas.map((n) => [n.comprobanteAsociadoId ?? "", dec(n._sum.importeTotal)]),
  );
  const imputadoPor = new Map<string, number>();
  for (const i of imputaciones) {
    imputadoPor.set(i.comprobanteId, redondear((imputadoPor.get(i.comprobanteId) ?? 0) + dec(i.importe)));
  }

  const conDeuda = new Set(ids);
  for (const c of comprobantes) {
    if (!conDeuda.has(c.id)) continue;
    const total = dec(c.importeTotal);
    const descontado = (acreditadoPor.get(c.id) ?? 0) + (imputadoPor.get(c.id) ?? 0);
    const saldo = redondear(total - descontado);
    out.set(c.id, {
      saldo,
      estado: saldo <= 0.01 ? "COBRADO" : descontado > 0.01 ? "PARCIAL" : "IMPAGO",
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// KPIs
// ---------------------------------------------------------------------------

export interface KpisCobranza {
  cobradoMes: number;
  cobradoMesAnterior: number;
  deudaTotal: number;
  deudaVencida: number;
  porcentajeVencido: number | null;
  diasPromedioCobro: number | null;
  topDeudores: { id: string; razonSocial: string; saldo: number; dias: number }[];
}

export async function calcularKpisCobranza(referencia: Date = new Date()): Promise<KpisCobranza> {
  const inicioMes = startOfMonth(referencia);
  const finMes = addMonths(inicioMes, 1);
  const inicioMesAnterior = addMonths(inicioMes, -1);
  const haceSeisMeses = addMonths(inicioMes, -6);

  const [cuentas, delMes, delMesAnterior, imputadas] = await Promise.all([
    estadoDeCuenta(undefined, referencia),
    prisma.cobro.aggregate({
      where: { anuladoAt: null, fecha: { gte: inicioMes, lt: finMes } },
      _sum: { importe: true },
    }),
    prisma.cobro.aggregate({
      where: { anuladoAt: null, fecha: { gte: inicioMesAnterior, lt: inicioMes } },
      _sum: { importe: true },
    }),
    prisma.cobroImputacion.findMany({
      where: { cobro: { anuladoAt: null, fecha: { gte: haceSeisMeses } } },
      select: {
        importe: true,
        cobro: { select: { fecha: true } },
        comprobante: { select: { fechaEmision: true } },
      },
    }),
  ]);

  const antiguedad = resumirAntiguedad(cuentas.flatMap((c) => c.cargos));
  const aCuentaTotal = cuentas.reduce((a, c) => a + c.saldo.aCuenta, 0);
  const deudaTotal = redondear(antiguedad.total - aCuentaTotal);

  return {
    cobradoMes: dec(delMes._sum.importe),
    cobradoMesAnterior: dec(delMesAnterior._sum.importe),
    deudaTotal,
    deudaVencida: antiguedad.vencido,
    porcentajeVencido:
      antiguedad.total > 0 ? redondear((antiguedad.vencido / antiguedad.total) * 100, 1) : null,
    diasPromedioCobro: diasPromedioDeCobro(
      imputadas.map((i) => ({
        fechaCobro: i.cobro.fecha,
        fechaEmision: i.comprobante.fechaEmision,
        importe: dec(i.importe),
      })),
    ),
    topDeudores: cuentas
      .filter((c) => c.saldo.saldo > 0.01)
      .slice(0, 5)
      .map((c) => ({
        id: c.clienteId,
        razonSocial: c.razonSocial,
        saldo: c.saldo.saldo,
        dias: Math.max(0, ...c.cargos.filter((x) => x.saldo > 0.01).map((x) => x.dias)),
      })),
  };
}
