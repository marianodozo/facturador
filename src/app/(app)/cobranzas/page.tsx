import Link from "next/link";
import { requerirSesion } from "@/lib/auth";
import { formatearMoneda } from "@/lib/fiscal";
import { TRAMOS, antiguedadVacia, redondearAntiguedad } from "@/lib/cobranzas";
import { estadoDeCuenta } from "@/lib/cobranzas-datos";
import { Card, Tabla, Td, Th, Titulo, Vacio } from "@/components/ui";

export const dynamic = "force-dynamic";

export default async function CobranzasPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; solo?: string }>;
}) {
  await requerirSesion();
  const { q, solo } = await searchParams;

  let cuentas = await estadoDeCuenta();

  if (q) {
    const needle = q.toLowerCase();
    cuentas = cuentas.filter(
      (c) =>
        c.razonSocial.toLowerCase().includes(needle) || c.codigo.toLowerCase().includes(needle),
    );
  }
  if (solo === "vencida") cuentas = cuentas.filter((c) => c.saldo.antiguedad.vencido > 0.01);
  else if (solo !== "todos") cuentas = cuentas.filter((c) => Math.abs(c.saldo.saldo) > 0.01);

  // Totales de la columna, para el pie de tabla
  const totales = cuentas.reduce(
    (acc, c) => {
      for (const t of TRAMOS) acc.antiguedad[t.clave] += c.saldo.antiguedad[t.clave];
      acc.antiguedad.total += c.saldo.antiguedad.total;
      acc.antiguedad.vencido += c.saldo.antiguedad.vencido;
      acc.aCuenta += c.saldo.aCuenta;
      acc.saldo += c.saldo.saldo;
      return acc;
    },
    { antiguedad: antiguedadVacia(), aCuenta: 0, saldo: 0 },
  );
  const ant = redondearAntiguedad(totales.antiguedad);

  const porcentajeVencido =
    ant.total > 0 ? Math.round((ant.vencido / ant.total) * 1000) / 10 : null;

  return (
    <>
      <Titulo
        descripcion={
          <>
            {formatearMoneda(totales.saldo)} de deuda en {cuentas.length} cliente(s)
            {porcentajeVencido !== null && (
              <> · {porcentajeVencido}% vencido ({formatearMoneda(ant.vencido)})</>
            )}
          </>
        }
      >
        Cobranzas
      </Titulo>

      <Card>
        <form className="mb-4 flex flex-wrap gap-2">
          <input
            name="q"
            defaultValue={q ?? ""}
            placeholder="Buscar cliente…"
            className="w-full max-w-sm rounded-lg border border-gray-300 px-3 py-2 text-sm"
          />
          <select
            name="solo"
            defaultValue={solo ?? ""}
            className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm"
          >
            <option value="">Con saldo</option>
            <option value="vencida">Sólo con deuda vencida</option>
            <option value="todos">Todos</option>
          </select>
          <button className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50">
            Filtrar
          </button>
        </form>

        {cuentas.length === 0 ? (
          <Vacio mensaje="No hay clientes con saldo pendiente" />
        ) : (
          <Tabla>
            <thead>
              <tr>
                <Th>Cliente</Th>
                {TRAMOS.map((t) => (
                  <Th key={t.clave} className="text-right">
                    {t.etiqueta}
                  </Th>
                ))}
                <Th className="text-right">A cuenta</Th>
                <Th className="text-right">Saldo</Th>
              </tr>
            </thead>
            <tbody>
              {cuentas.map((c) => (
                <tr key={c.clienteId} className="hover:bg-gray-50">
                  <Td>
                    <Link
                      href={`/cobranzas/${c.clienteId}`}
                      className="font-medium hover:text-marca-700"
                    >
                      {c.razonSocial}
                    </Link>
                    <p className="text-xs text-gray-500">{c.codigo}</p>
                  </Td>
                  {TRAMOS.map((t) => {
                    const v = c.saldo.antiguedad[t.clave];
                    return (
                      <Td
                        key={t.clave}
                        className={`tabular text-right ${
                          v > 0 && t.clave === "mas90"
                            ? "font-medium text-red-700"
                            : v > 0 && t.clave !== "alDia"
                              ? "text-amber-700"
                              : "text-gray-600"
                        }`}
                      >
                        {v > 0.01 ? formatearMoneda(v) : "—"}
                      </Td>
                    );
                  })}
                  <Td className="tabular text-right text-emerald-700">
                    {c.saldo.aCuenta > 0.01 ? formatearMoneda(c.saldo.aCuenta) : "—"}
                  </Td>
                  <Td className="tabular text-right font-medium">
                    {formatearMoneda(c.saldo.saldo)}
                  </Td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-gray-200 font-medium">
                <Td>Total</Td>
                {TRAMOS.map((t) => (
                  <Td key={t.clave} className="tabular text-right">
                    {ant[t.clave] > 0.01 ? formatearMoneda(ant[t.clave]) : "—"}
                  </Td>
                ))}
                <Td className="tabular text-right">
                  {totales.aCuenta > 0.01 ? formatearMoneda(totales.aCuenta) : "—"}
                </Td>
                <Td className="tabular text-right">{formatearMoneda(totales.saldo)}</Td>
              </tr>
            </tfoot>
          </Tabla>
        )}
      </Card>

      <p className="mt-4 text-xs text-gray-500">
        La antigüedad se cuenta desde el vencimiento de cada comprobante. Una factura sin fecha de
        vencimiento se considera vencida desde su emisión. &quot;A cuenta&quot; es lo cobrado que
        todavía no se imputó a ninguna factura.
      </p>
    </>
  );
}
