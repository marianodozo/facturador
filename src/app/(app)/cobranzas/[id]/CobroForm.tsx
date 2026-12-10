"use client";

import { useActionState, useState } from "react";
import { registrarCobro, type EstadoForm } from "../actions";
import { NOMBRE_MEDIO_PAGO } from "@/lib/cobranzas";
import { formatearMoneda, formatearNumero } from "@/lib/fiscal";
import { Alerta, Boton, Campo, Card, Input, Select, TextArea } from "@/components/ui";

export interface CargoParaImputar {
  id: string;
  etiqueta: string;
  ptoVta: number;
  numero: number | null;
  vence: string;
  dias: number;
  saldo: number;
}

const MEDIOS = Object.entries(NOMBRE_MEDIO_PAGO);

export function CobroForm({
  clienteId,
  cargos,
  hoy,
}: {
  clienteId: string;
  cargos: CargoParaImputar[];
  hoy: string;
}) {
  const [estado, accion, pendiente] = useActionState(registrarCobro, {} as EstadoForm);
  const [modo, setModo] = useState<"AUTOMATICO" | "MANUAL">("AUTOMATICO");

  return (
    <form action={accion} className="space-y-4">
      <input type="hidden" name="clienteId" value={clienteId} />
      {estado?.error && <Alerta tono="error">{estado.error}</Alerta>}
      {estado?.ok && <Alerta tono="exito">{estado.ok}</Alerta>}

      <Card title="Registrar un cobro">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Campo label="Fecha">
            <Input type="date" name="fecha" defaultValue={hoy} required />
          </Campo>
          <Campo label="Importe recibido">
            <Input
              type="number"
              name="importe"
              step="0.01"
              min="0.01"
              placeholder="0,00"
              required
            />
          </Campo>
          <Campo label="Medio">
            <Select name="medio" defaultValue="TRANSFERENCIA">
              {MEDIOS.map(([v, n]) => (
                <option key={v} value={v}>
                  {n}
                </option>
              ))}
            </Select>
          </Campo>
          <Campo label="Referencia" ayuda="Nº de transferencia, cheque o cupón">
            <Input name="referencia" />
          </Campo>
        </div>

        <div className="mt-4">
          <Campo label="Notas">
            <TextArea name="notas" rows={2} />
          </Campo>
        </div>

        <fieldset className="mt-4 border-t border-gray-100 pt-4">
          <legend className="sr-only">Imputación</legend>
          <input type="hidden" name="modo" value={modo} />

          <div className="flex flex-wrap gap-4 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="radio"
                checked={modo === "AUTOMATICO"}
                onChange={() => setModo("AUTOMATICO")}
              />
              Imputar automáticamente a las facturas más viejas
            </label>
            <label className="flex items-center gap-2">
              <input type="radio" checked={modo === "MANUAL"} onChange={() => setModo("MANUAL")} />
              Elegir a mano
            </label>
          </div>

          {cargos.length === 0 ? (
            <p className="mt-3 text-sm text-gray-500">
              El cliente no tiene facturas pendientes: el cobro va a quedar entero como saldo a
              cuenta.
            </p>
          ) : modo === "AUTOMATICO" ? (
            <p className="mt-3 text-xs text-gray-500">
              Se van a cancelar primero las {cargos.length} facturas pendientes por orden de
              vencimiento, empezando por {cargos[0].etiqueta}. Lo que sobre queda a cuenta.
            </p>
          ) : (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-gray-200 text-left text-xs text-gray-500">
                    <th className="pb-2">Comprobante</th>
                    <th className="pb-2">Vence</th>
                    <th className="pb-2 text-right">Saldo</th>
                    <th className="pb-2 text-right">Imputar</th>
                  </tr>
                </thead>
                <tbody>
                  {cargos.map((c) => (
                    <tr key={c.id} className="border-b border-gray-50">
                      <td className="py-1.5">
                        {c.etiqueta}{" "}
                        <span className="tabular text-xs text-gray-500">
                          {formatearNumero(c.ptoVta, c.numero)}
                        </span>
                      </td>
                      <td className="tabular py-1.5 text-gray-600">
                        {c.vence}
                        {c.dias > 0 && (
                          <span className="ml-1 text-xs text-amber-700">+{c.dias}d</span>
                        )}
                      </td>
                      <td className="tabular py-1.5 text-right">{formatearMoneda(c.saldo)}</td>
                      <td className="py-1.5 text-right">
                        <input
                          type="number"
                          name={`imp_${c.id}`}
                          step="0.01"
                          min="0"
                          max={c.saldo}
                          placeholder="0,00"
                          className="w-28 rounded-lg border border-gray-300 px-2 py-1 text-right text-sm"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-2 text-xs text-gray-500">
                Dejá en blanco lo que no quieras imputar. Lo que no se impute queda a cuenta del
                cliente.
              </p>
            </div>
          )}
        </fieldset>

        <div className="mt-4">
          <Boton type="submit" disabled={pendiente}>
            {pendiente ? "Registrando…" : "Registrar cobro"}
          </Boton>
        </div>
      </Card>
    </form>
  );
}
