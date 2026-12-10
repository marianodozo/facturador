import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { requerirSesion } from "@/lib/auth";
import { puede } from "@/lib/session";
import { NOMBRE_COMPROBANTE, formatearMoneda, formatearNumero } from "@/lib/fiscal";
import {
  NOMBRE_ESTADO_COBRO,
  NOMBRE_MEDIO_PAGO,
  TRAMOS,
  cuentaCorriente,
} from "@/lib/cobranzas";
import { cobrosDeCliente, estadoDeCuenta, movimientosDeCliente } from "@/lib/cobranzas-datos";
import { Alerta, Badge, Boton, Card, Tabla, Td, Th, Titulo, Vacio } from "@/components/ui";
import { CobroForm, type CargoParaImputar } from "./CobroForm";
import { anularCobro } from "../actions";

export const dynamic = "force-dynamic";

const fecha = (d: Date) => d.toLocaleDateString("es-AR");

export default async function CuentaClientePage({ params }: { params: Promise<{ id: string }> }) {
  const sesion = await requerirSesion();
  const { id } = await params;

  const cliente = await prisma.cliente.findUnique({
    where: { id },
    select: { id: true, codigo: true, razonSocial: true, condicionPago: true, diasVencimiento: true },
  });
  if (!cliente) notFound();

  const [[cuenta], movimientos, cobros] = await Promise.all([
    estadoDeCuenta(id),
    movimientosDeCliente(id),
    cobrosDeCliente(id),
  ]);

  const saldo = cuenta?.saldo ?? {
    pendiente: 0,
    aCuenta: 0,
    saldo: 0,
    antiguedad: { alDia: 0, t1a30: 0, t31a60: 0, t61a90: 0, mas90: 0, total: 0, vencido: 0 },
  };
  const cargos = cuenta?.cargos ?? [];
  const pendientes = cargos.filter((c) => c.saldo > 0.01);
  const cc = cuentaCorriente(movimientos);

  const puedeCobrar = puede(sesion.rol, "cobranzas:escribir");
  const puedeAnular = puede(sesion.rol, "cobranzas:anular");

  const paraImputar: CargoParaImputar[] = pendientes
    .sort(
      (a, b) =>
        (a.fechaVtoPago ?? a.fechaEmision).getTime() - (b.fechaVtoPago ?? b.fechaEmision).getTime(),
    )
    .map((c) => ({
      id: c.id,
      etiqueta: NOMBRE_COMPROBANTE[c.tipo],
      ptoVta: c.ptoVta,
      numero: c.numero,
      vence: fecha(c.fechaVtoPago ?? c.fechaEmision),
      dias: c.dias,
      saldo: c.saldo,
    }));

  const hoy = new Date().toISOString().slice(0, 10);

  return (
    <>
      <Titulo
        descripcion={
          <>
            {cliente.codigo}
            {cliente.condicionPago ? ` · ${cliente.condicionPago}` : ""} ·{" "}
            <Link href={`/clientes/${cliente.id}`} className="text-marca-600 hover:underline">
              ver ficha
            </Link>
          </>
        }
        acciones={
          <Link
            href="/cobranzas"
            className="inline-flex items-center rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
          >
            Volver
          </Link>
        }
      >
        {cliente.razonSocial}
      </Titulo>

      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Card>
          <p className="text-xs text-gray-500">Saldo</p>
          <p
            className={`tabular mt-1 text-2xl font-semibold ${
              saldo.saldo > 0.01 ? "text-gray-900" : "text-emerald-700"
            }`}
          >
            {formatearMoneda(saldo.saldo)}
          </p>
        </Card>
        <Card>
          <p className="text-xs text-gray-500">Vencido</p>
          <p
            className={`tabular mt-1 text-2xl font-semibold ${
              saldo.antiguedad.vencido > 0.01 ? "text-red-700" : "text-gray-400"
            }`}
          >
            {formatearMoneda(saldo.antiguedad.vencido)}
          </p>
        </Card>
        <Card>
          <p className="text-xs text-gray-500">A cuenta</p>
          <p className="tabular mt-1 text-2xl font-semibold text-emerald-700">
            {formatearMoneda(saldo.aCuenta)}
          </p>
        </Card>
      </div>

      {saldo.antiguedad.total > 0.01 && (
        <Card title="Antigüedad de la deuda" className="mb-4">
          <div className="grid grid-cols-5 gap-2 text-center">
            {TRAMOS.map((t) => (
              <div key={t.clave} className="rounded-lg bg-gray-50 px-2 py-3">
                <p className="text-[11px] text-gray-500">{t.etiqueta}</p>
                <p className="tabular mt-0.5 text-sm font-medium">
                  {saldo.antiguedad[t.clave] > 0.01
                    ? formatearMoneda(saldo.antiguedad[t.clave])
                    : "—"}
                </p>
              </div>
            ))}
          </div>
        </Card>
      )}

      {puedeCobrar && (
        <div className="mb-4">
          <CobroForm clienteId={cliente.id} cargos={paraImputar} hoy={hoy} />
        </div>
      )}

      <Card title="Comprobantes con saldo" className="mb-4">
        {pendientes.length === 0 ? (
          <Vacio mensaje="No queda nada pendiente de cobro" />
        ) : (
          <Tabla>
            <thead>
              <tr>
                <Th>Comprobante</Th>
                <Th>Emisión</Th>
                <Th>Vence</Th>
                <Th className="text-right">Total</Th>
                <Th className="text-right">Cobrado</Th>
                <Th className="text-right">Saldo</Th>
                <Th>Estado</Th>
              </tr>
            </thead>
            <tbody>
              {pendientes.map((c) => (
                <tr key={c.id} className="hover:bg-gray-50">
                  <Td>
                    <Link href={`/comprobantes/${c.id}`} className="font-medium hover:text-marca-700">
                      {NOMBRE_COMPROBANTE[c.tipo]}
                    </Link>
                    <p className="tabular text-xs text-gray-500">
                      {formatearNumero(c.ptoVta, c.numero)}
                    </p>
                  </Td>
                  <Td className="tabular text-gray-600">{fecha(c.fechaEmision)}</Td>
                  <Td className="tabular text-gray-600">
                    {fecha(c.fechaVtoPago ?? c.fechaEmision)}
                    {c.dias > 0 && (
                      <span className="ml-1 text-xs font-medium text-amber-700">
                        +{c.dias}d
                      </span>
                    )}
                  </Td>
                  <Td className="tabular text-right">{formatearMoneda(c.importeTotal)}</Td>
                  <Td className="tabular text-right text-gray-600">
                    {formatearMoneda(c.imputado + c.acreditado)}
                  </Td>
                  <Td className="tabular text-right font-medium">{formatearMoneda(c.saldo)}</Td>
                  <Td>
                    <Badge tono={c.estadoCobro === "PARCIAL" ? "ambar" : "rojo"}>
                      {NOMBRE_ESTADO_COBRO[c.estadoCobro]}
                    </Badge>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Tabla>
        )}
      </Card>

      <Card title="Cobros registrados" className="mb-4">
        {cobros.length === 0 ? (
          <Vacio mensaje="Todavía no se registró ningún cobro de este cliente" />
        ) : (
          <div className="space-y-3">
            {cobros.map((c) => {
              const imputado = c.imputaciones.reduce((a, i) => a + Number(i.importe), 0);
              const libre = Number(c.importe) - imputado;
              return (
                <div
                  key={c.id}
                  className={`rounded-lg border px-4 py-3 ${
                    c.anuladoAt ? "border-gray-200 bg-gray-50" : "border-gray-200"
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className="text-sm font-medium">
                        <span className="tabular">{formatearMoneda(Number(c.importe))}</span> ·{" "}
                        {NOMBRE_MEDIO_PAGO[c.medio]}
                        {c.referencia ? ` ${c.referencia}` : ""}
                        {c.anuladoAt && (
                          <span className="ml-2">
                            <Badge tono="gris">Anulado</Badge>
                          </span>
                        )}
                      </p>
                      <p className="mt-0.5 text-xs text-gray-500">
                        {fecha(c.fecha)}
                        {c.createdBy ? ` · cargado por ${c.createdBy.nombre}` : ""}
                        {libre > 0.01 && !c.anuladoAt
                          ? ` · ${formatearMoneda(libre)} a cuenta`
                          : ""}
                      </p>
                      {c.notas && <p className="mt-1 text-xs text-gray-600">{c.notas}</p>}
                      {c.motivoAnulacion && (
                        <p className="mt-1 text-xs text-gray-600">
                          Motivo de la anulación: {c.motivoAnulacion}
                        </p>
                      )}
                    </div>

                    {puedeAnular && !c.anuladoAt && (
                      <form action={anularCobro} className="flex items-center gap-2">
                        <input type="hidden" name="cobroId" value={c.id} />
                        <input
                          name="motivo"
                          placeholder="Motivo"
                          className="w-40 rounded-lg border border-gray-300 px-2 py-1 text-xs"
                        />
                        <Boton variante="peligro" type="submit" className="px-2 py-1 text-xs">
                          Anular
                        </Boton>
                      </form>
                    )}
                  </div>

                  {c.imputaciones.length > 0 && (
                    <ul className="mt-2 space-y-0.5 border-t border-gray-100 pt-2">
                      {c.imputaciones.map((i) => (
                        <li key={i.id} className="flex justify-between text-xs text-gray-600">
                          <Link
                            href={`/comprobantes/${i.comprobante.id}`}
                            className="hover:text-marca-700"
                          >
                            {NOMBRE_COMPROBANTE[i.comprobante.tipo]}{" "}
                            {formatearNumero(i.comprobante.puntoVenta.numero, i.comprobante.numero)}
                          </Link>
                          <span className="tabular">{formatearMoneda(Number(i.importe))}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <Card title="Cuenta corriente">
        {cc.length === 0 ? (
          <Vacio mensaje="Sin movimientos" />
        ) : (
          <Tabla>
            <thead>
              <tr>
                <Th>Fecha</Th>
                <Th>Movimiento</Th>
                <Th className="text-right">Debe</Th>
                <Th className="text-right">Haber</Th>
                <Th className="text-right">Saldo</Th>
              </tr>
            </thead>
            <tbody>
              {cc.map((m) => (
                <tr key={`${m.tipoMovimiento}-${m.id}`} className={m.anulado ? "text-gray-400" : ""}>
                  <Td className="tabular text-gray-600">{fecha(m.fecha)}</Td>
                  <Td>
                    {m.href ? (
                      <Link href={m.href} className="hover:text-marca-700">
                        {m.detalle}
                      </Link>
                    ) : (
                      m.detalle
                    )}
                    {m.anulado && <span className="ml-1 text-xs">(anulado)</span>}
                  </Td>
                  <Td className="tabular text-right">
                    {m.importe > 0 ? formatearMoneda(m.importe) : "—"}
                  </Td>
                  <Td className="tabular text-right">
                    {m.importe < 0 ? formatearMoneda(-m.importe) : "—"}
                  </Td>
                  <Td className="tabular text-right font-medium">{formatearMoneda(m.acumulado)}</Td>
                </tr>
              ))}
            </tbody>
          </Tabla>
        )}
      </Card>

      {saldo.aCuenta > 0.01 && (
        <div className="mt-4">
          <Alerta tono="info">
            Hay {formatearMoneda(saldo.aCuenta)} cobrados sin imputar a ninguna factura. Ya están
            descontados del saldo, así que no hacen falta ajustes: cuando se emita la próxima
            factura, imputalos desde este formulario eligiendo &quot;Elegir a mano&quot;.
          </Alerta>
        </div>
      )}
    </>
  );
}
