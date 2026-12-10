import Link from "next/link";
import { prisma, dec } from "@/lib/db";
import { requerirSesion } from "@/lib/auth";
import { NOMBRE_COMPROBANTE, formatearMoneda, formatearNumero } from "@/lib/fiscal";
import { Alerta, Badge, Boton, Card, Tabla, Td, Th, Titulo, Vacio } from "@/components/ui";
import { puede } from "@/lib/session";
import { descartarBorradores, descartarUno } from "./actions";
import { estadoDeCobroDe } from "@/lib/cobranzas-datos";
import { NOMBRE_ESTADO_COBRO } from "@/lib/cobranzas";
import { EstadoBadge } from "@/components/estados";
import type { EstadoComprobante, TipoComprobante } from "@prisma/client";

export const dynamic = "force-dynamic";

const ESTADOS: EstadoComprobante[] = [
  "BORRADOR",
  "OBSERVADO",
  "APROBADO",
  "AUTORIZADO",
  "RECHAZADO",
  "ANULADO",
];

export default async function ComprobantesPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; estado?: string; tipo?: string; periodo?: string }>;
}) {
  const sesion = await requerirSesion();
  const { q, estado, tipo, periodo } = await searchParams;

  const comprobantes = await prisma.comprobante.findMany({
    where: {
      ...(estado ? { estado: estado as EstadoComprobante } : {}),
      ...(tipo ? { tipo: tipo as TipoComprobante } : {}),
      ...(periodo ? { periodo } : {}),
      ...(q
        ? {
            OR: [
              { cliRazonSocial: { contains: q, mode: "insensitive" as const } },
              { cliNroDoc: { contains: q } },
              { cae: { contains: q } },
            ],
          }
        : {}),
    },
    include: { puntoVenta: true },
    orderBy: [{ fechaEmision: "desc" }, { numero: "desc" }],
    take: 200,
  });

  const total = comprobantes
    .filter((c) => c.estado === "AUTORIZADO")
    .reduce((a, c) => a + (c.tipo.startsWith("NOTA_CREDITO") ? -1 : 1) * dec(c.importeTotal), 0);

  const cobro = await estadoDeCobroDe(comprobantes);

  const puedeEscribir = puede(sesion.rol, "comprobantes:escribir");
  const esFiltroDeBorradores = estado === "BORRADOR" || estado === "OBSERVADO";

  return (
    <>
      <Titulo descripcion={`${comprobantes.length} comprobantes · autorizados ${formatearMoneda(total)}`}>
        Comprobantes
      </Titulo>

      <Card>
        <form className="mb-4 flex flex-wrap gap-2">
          <input
            name="q"
            defaultValue={q ?? ""}
            placeholder="Buscar por cliente, CUIT o CAE…"
            className="w-full max-w-sm rounded-lg border border-gray-300 px-3 py-2 text-sm"
          />
          <select
            name="estado"
            defaultValue={estado ?? ""}
            className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm"
          >
            <option value="">Todos los estados</option>
            {ESTADOS.map((e) => (
              <option key={e} value={e}>
                {e.charAt(0) + e.slice(1).toLowerCase()}
              </option>
            ))}
          </select>
          <select
            name="tipo"
            defaultValue={tipo ?? ""}
            className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm"
          >
            <option value="">Todos los tipos</option>
            {Object.entries(NOMBRE_COMPROBANTE).map(([v, n]) => (
              <option key={v} value={v}>
                {n}
              </option>
            ))}
          </select>
          <input
            name="periodo"
            defaultValue={periodo ?? ""}
            placeholder="AAAA-MM"
            className="w-28 rounded-lg border border-gray-300 px-3 py-2 text-sm"
          />
          <button className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50">
            Filtrar
          </button>
        </form>

        {puedeEscribir && esFiltroDeBorradores && comprobantes.length > 0 && (
          <div className="mb-4">
            <Alerta tono="aviso">
              <form action={descartarBorradores} className="flex flex-wrap items-center gap-3">
                <input type="hidden" name="estado" value={estado} />
                <input type="hidden" name="periodo" value={periodo ?? ""} />
                <input type="hidden" name="q" value={q ?? ""} />
                <span className="flex-1">
                  Los borradores no se envían a ARCA y se pueden descartar sin consecuencias.
                  Este filtro alcanza {comprobantes.length}
                  {comprobantes.length === 200 ? "+" : ""}.
                </span>
                <Boton variante="peligro" type="submit">
                  Descartar los que coinciden
                </Boton>
              </form>
            </Alerta>
          </div>
        )}

        {comprobantes.length === 0 ? (
          <Vacio mensaje="No hay comprobantes que coincidan con el filtro" />
        ) : (
          <Tabla>
            <thead>
              <tr>
                <Th>Comprobante</Th>
                <Th>Cliente</Th>
                <Th>Fecha</Th>
                <Th>Estado</Th>
                <Th>CAE</Th>
                <Th>Cobro</Th>
                <Th className="text-right">Total</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {comprobantes.map((c) => (
                <tr key={c.id} className="hover:bg-gray-50">
                  <Td>
                    <Link href={`/comprobantes/${c.id}`} className="font-medium hover:text-marca-700">
                      {NOMBRE_COMPROBANTE[c.tipo]}
                    </Link>
                    <p className="tabular text-xs text-gray-500">
                      {formatearNumero(c.puntoVenta.numero, c.numero)}
                    </p>
                  </Td>
                  <Td className="text-gray-700">{c.cliRazonSocial}</Td>
                  <Td className="tabular text-gray-600">
                    {c.fechaEmision.toLocaleDateString("es-AR")}
                  </Td>
                  <Td>
                    <EstadoBadge estado={c.estado} />
                  </Td>
                  <Td className="tabular text-xs text-gray-500">{c.cae ?? "—"}</Td>
                  <Td>
                    {(() => {
                      const e = cobro.get(c.id);
                      if (!e) return <span className="text-xs text-gray-400">—</span>;
                      return (
                        <Badge
                          tono={
                            e.estado === "COBRADO" ? "verde" : e.estado === "PARCIAL" ? "ambar" : "rojo"
                          }
                        >
                          {NOMBRE_ESTADO_COBRO[e.estado]}
                        </Badge>
                      );
                    })()}
                  </Td>
                  <Td className="tabular text-right font-medium">
                    {formatearMoneda(dec(c.importeTotal), c.moneda)}
                  </Td>
                  <Td className="text-right">
                    <span className="flex items-center justify-end gap-3">
                      <a
                        href={`/api/comprobantes/${c.id}/pdf`}
                        target="_blank"
                        rel="noopener"
                        className="text-sm text-marca-600 hover:underline"
                      >
                        PDF
                      </a>
                      {puedeEscribir && c.estado !== "AUTORIZADO" && (
                        <form action={descartarUno}>
                          <input type="hidden" name="comprobanteId" value={c.id} />
                          <button className="text-sm text-gray-400 hover:text-red-600">
                            Descartar
                          </button>
                        </form>
                      )}
                    </span>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Tabla>
        )}
      </Card>
    </>
  );
}
