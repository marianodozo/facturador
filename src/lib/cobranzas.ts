import type { TipoComprobante } from "@prisma/client";
import { esNotaCredito, redondear } from "@/lib/fiscal";

/**
 * Cuenta corriente y antigüedad de deuda.
 *
 * Todo lo que está acá es cálculo puro: recibe filas ya leídas de la base y
 * devuelve saldos. Las consultas viven en `cobranzas-datos.ts`, así esta parte
 * se puede verificar sin base (`scripts/verificar-cobranzas.ts`).
 *
 * El modelo es el de una cuenta corriente clásica:
 *
 *   saldo del cliente = facturas y notas de débito
 *                     − notas de crédito
 *                     − cobros no anulados
 *
 * La imputación de un cobro a facturas puntuales no cambia ese saldo: sirve
 * para saber *cuál* factura quedó paga y, con eso, para la antigüedad. Lo que
 * se cobra sin imputar queda como saldo a cuenta.
 */

// ---------------------------------------------------------------------------
// Tramos de antigüedad
// ---------------------------------------------------------------------------

export const TRAMOS = [
  { clave: "alDia", etiqueta: "Al día", hasta: 0 },
  { clave: "t1a30", etiqueta: "1 a 30", hasta: 30 },
  { clave: "t31a60", etiqueta: "31 a 60", hasta: 60 },
  { clave: "t61a90", etiqueta: "61 a 90", hasta: 90 },
  { clave: "mas90", etiqueta: "+90", hasta: Infinity },
] as const;

export type ClaveTramo = (typeof TRAMOS)[number]["clave"];

export type Antiguedad = Record<ClaveTramo, number> & { total: number; vencido: number };

export function antiguedadVacia(): Antiguedad {
  return { alDia: 0, t1a30: 0, t31a60: 0, t61a90: 0, mas90: 0, total: 0, vencido: 0 };
}

/** Redondea todos los tramos a dos decimales (para totales acumulados). */
export function redondearAntiguedad(a: Antiguedad): Antiguedad {
  const out = antiguedadVacia();
  for (const k of Object.keys(out) as (keyof Antiguedad)[]) out[k] = redondear(a[k]);
  return out;
}

/**
 * Días de atraso de un comprobante.
 *
 * Sin fecha de vencimiento se usa la de emisión: una factura "contado" está
 * vencida desde que se emitió. Negativo significa que todavía no venció.
 */
export function diasDeAtraso(fechaVto: Date | null, fechaEmision: Date, hoy: Date): number {
  const vto = fechaVto ?? fechaEmision;
  const DIA = 24 * 60 * 60 * 1000;
  const a = Date.UTC(hoy.getFullYear(), hoy.getMonth(), hoy.getDate());
  const b = Date.UTC(vto.getFullYear(), vto.getMonth(), vto.getDate());
  return Math.round((a - b) / DIA);
}

export function tramoDeAtraso(dias: number): ClaveTramo {
  for (const t of TRAMOS) if (dias <= t.hasta) return t.clave;
  return "mas90";
}

// ---------------------------------------------------------------------------
// Saldo de un comprobante
// ---------------------------------------------------------------------------

/** Un comprobante que genera deuda, con lo que ya se le descontó. */
export interface Cargo {
  id: string;
  tipo: TipoComprobante;
  ptoVta: number;
  numero: number | null;
  fechaEmision: Date;
  fechaVtoPago: Date | null;
  importeTotal: number;
  /** Notas de crédito autorizadas que apuntan a este comprobante. */
  acreditado: number;
  /** Suma de las imputaciones de cobros no anulados. */
  imputado: number;
}

export type EstadoCobro = "COBRADO" | "PARCIAL" | "IMPAGO";

export interface CargoConSaldo extends Cargo {
  saldo: number;
  dias: number;
  tramo: ClaveTramo;
  estadoCobro: EstadoCobro;
}

/** Tolerancia de un centavo: evita que un redondeo deje "deuda" de $0,004. */
const EPSILON = 0.01;

export function saldoDeCargo(c: Cargo, hoy: Date): CargoConSaldo {
  const saldo = redondear(c.importeTotal - c.acreditado - c.imputado);
  const cobradoOAcreditado = c.acreditado + c.imputado;
  const dias = diasDeAtraso(c.fechaVtoPago, c.fechaEmision, hoy);

  const estadoCobro: EstadoCobro =
    saldo <= EPSILON ? "COBRADO" : cobradoOAcreditado > EPSILON ? "PARCIAL" : "IMPAGO";

  return { ...c, saldo, dias, tramo: tramoDeAtraso(dias), estadoCobro };
}

export function saldosDeCargos(cargos: Cargo[], hoy: Date): CargoConSaldo[] {
  return cargos.map((c) => saldoDeCargo(c, hoy));
}

/** Reparte los saldos pendientes en los tramos de antigüedad. */
export function resumirAntiguedad(cargos: CargoConSaldo[]): Antiguedad {
  const r = antiguedadVacia();
  for (const c of cargos) {
    if (c.saldo <= EPSILON) continue;
    r[c.tramo] = redondear(r[c.tramo] + c.saldo);
    r.total = redondear(r.total + c.saldo);
    if (c.tramo !== "alDia") r.vencido = redondear(r.vencido + c.saldo);
  }
  return r;
}

// ---------------------------------------------------------------------------
// Saldo del cliente
// ---------------------------------------------------------------------------

export interface SaldoCliente {
  /** Suma de los saldos pendientes de las facturas y notas de débito. */
  pendiente: number;
  /** Cobros registrados que todavía no se imputaron a ninguna factura. */
  aCuenta: number;
  /** Lo que el cliente debe de verdad: pendiente − a cuenta. */
  saldo: number;
  antiguedad: Antiguedad;
}

export function saldoDeCliente(cargos: CargoConSaldo[], aCuenta: number): SaldoCliente {
  const antiguedad = resumirAntiguedad(cargos);
  return {
    pendiente: antiguedad.total,
    aCuenta: redondear(aCuenta),
    saldo: redondear(antiguedad.total - aCuenta),
    antiguedad,
  };
}

// ---------------------------------------------------------------------------
// Imputación automática
// ---------------------------------------------------------------------------

export interface Imputacion {
  comprobanteId: string;
  importe: number;
}

/**
 * Reparte un importe sobre los cargos pendientes, de lo más viejo a lo más
 * nuevo, que es cómo se imputa un pago por defecto.
 *
 * Lo que no alcanza a cubrirse queda sin imputar: el llamador lo deja como
 * saldo a cuenta. Devuelve sólo las imputaciones con importe mayor a cero.
 */
export function imputarAutomatico(cargos: CargoConSaldo[], importe: number): Imputacion[] {
  let resto = redondear(importe);
  const orden = [...cargos]
    .filter((c) => c.saldo > EPSILON)
    .sort((a, b) => {
      const va = (a.fechaVtoPago ?? a.fechaEmision).getTime();
      const vb = (b.fechaVtoPago ?? b.fechaEmision).getTime();
      return va - vb || a.fechaEmision.getTime() - b.fechaEmision.getTime();
    });

  const out: Imputacion[] = [];
  for (const c of orden) {
    if (resto <= EPSILON) break;
    const aplica = redondear(Math.min(c.saldo, resto));
    if (aplica <= 0) continue;
    out.push({ comprobanteId: c.id, importe: aplica });
    resto = redondear(resto - aplica);
  }
  return out;
}

/**
 * Valida un juego de imputaciones contra los saldos disponibles.
 *
 * Devuelve el mensaje del primer problema, o null si está todo bien. Se usa en
 * el alta del cobro: imputar más de lo que la factura debe dejaría saldos
 * negativos y deuda que no existe.
 */
export function validarImputaciones(
  cargos: CargoConSaldo[],
  imputaciones: Imputacion[],
  importeCobro: number,
): string | null {
  const porId = new Map(cargos.map((c) => [c.id, c]));
  let suma = 0;

  for (const i of imputaciones) {
    if (i.importe <= 0) return "Las imputaciones tienen que ser por un importe positivo";
    const c = porId.get(i.comprobanteId);
    if (!c) return "Hay una imputación a un comprobante que no es de este cliente";
    if (i.importe > c.saldo + EPSILON) {
      return `No se puede imputar más de lo que debe el comprobante ${c.ptoVta}-${c.numero ?? "?"}`;
    }
    suma = redondear(suma + i.importe);
  }

  if (suma > redondear(importeCobro) + EPSILON) {
    return "La suma de las imputaciones supera el importe del cobro";
  }
  return null;
}

// ---------------------------------------------------------------------------
// Cuenta corriente
// ---------------------------------------------------------------------------

export type TipoMovimiento = "COMPROBANTE" | "COBRO";

export interface Movimiento {
  id: string;
  tipoMovimiento: TipoMovimiento;
  fecha: Date;
  detalle: string;
  /** Positivo si aumenta la deuda, negativo si la baja. */
  importe: number;
  anulado?: boolean;
  href?: string;
}

/** Ordena los movimientos por fecha y les calcula el saldo corriente. */
export function cuentaCorriente(movimientos: Movimiento[]): (Movimiento & { acumulado: number })[] {
  const orden = [...movimientos].sort(
    (a, b) => a.fecha.getTime() - b.fecha.getTime() || a.id.localeCompare(b.id),
  );
  let acumulado = 0;
  return orden.map((m) => {
    if (!m.anulado) acumulado = redondear(acumulado + m.importe);
    return { ...m, acumulado };
  });
}

// ---------------------------------------------------------------------------
// Días promedio de cobro
// ---------------------------------------------------------------------------

export interface CobroImputado {
  fechaCobro: Date;
  fechaEmision: Date;
  importe: number;
}

/**
 * Días promedio de cobro, ponderados por importe.
 *
 * Mide cuánto tardó en entrar cada peso desde que se emitió la factura. Se
 * pondera por importe para que una factura chica cobrada tarde no distorsione
 * el número. Devuelve null si no hay cobros en el período.
 */
export function diasPromedioDeCobro(imputaciones: CobroImputado[]): number | null {
  let peso = 0;
  let suma = 0;
  const DIA = 24 * 60 * 60 * 1000;

  for (const i of imputaciones) {
    if (i.importe <= 0) continue;
    const dias = Math.max(0, Math.round((i.fechaCobro.getTime() - i.fechaEmision.getTime()) / DIA));
    suma += dias * i.importe;
    peso += i.importe;
  }
  return peso > 0 ? Math.round(suma / peso) : null;
}

// ---------------------------------------------------------------------------
// Varios
// ---------------------------------------------------------------------------

export const NOMBRE_MEDIO_PAGO = {
  TRANSFERENCIA: "Transferencia",
  EFECTIVO: "Efectivo",
  CHEQUE: "Cheque",
  DEBITO_AUTOMATICO: "Débito automático",
  TARJETA: "Tarjeta",
  OTRO: "Otro",
} as const;

export const NOMBRE_ESTADO_COBRO: Record<EstadoCobro, string> = {
  COBRADO: "Cobrado",
  PARCIAL: "Parcial",
  IMPAGO: "Impago",
};

/** Un comprobante genera deuda si es factura o nota de débito. */
export function generaDeuda(tipo: TipoComprobante): boolean {
  return !esNotaCredito(tipo);
}
