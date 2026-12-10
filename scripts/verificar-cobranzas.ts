/**
 * Verifica el cálculo de saldos, antigüedad e imputación de cobros.
 *
 * Es plata: si esto se equivoca, se reclama deuda que no existe o se deja de
 * reclamar la que sí. Todo lo que se prueba acá es puro, no toca la base.
 */
import {
  type Cargo,
  type CargoConSaldo,
  cuentaCorriente,
  diasDeAtraso,
  diasPromedioDeCobro,
  imputarAutomatico,
  resumirAntiguedad,
  saldoDeCargo,
  saldoDeCliente,
  saldosDeCargos,
  tramoDeAtraso,
  validarImputaciones,
} from "../src/lib/cobranzas";

let fallos = 0;
const ok = (c: boolean, m: string) => {
  if (!c) {
    fallos++;
    console.log("FALLA:", m);
  } else console.log("ok  :", m);
};

const HOY = new Date(2026, 11, 10); // 10/12/2026
const d = (y: number, m: number, dia: number) => new Date(y, m - 1, dia);

const cargo = (p: Partial<Cargo> & { id: string }): Cargo => ({
  tipo: "FACTURA_A",
  ptoVta: 2,
  numero: 1,
  fechaEmision: d(2026, 11, 1),
  fechaVtoPago: null,
  importeTotal: 121000,
  acreditado: 0,
  imputado: 0,
  ...p,
});

// --- días de atraso ---------------------------------------------------------

ok(diasDeAtraso(d(2026, 12, 1), d(2026, 11, 1), HOY) === 9, "vencida el 1/12 lleva 9 días");
ok(diasDeAtraso(d(2026, 12, 10), d(2026, 11, 1), HOY) === 0, "vence hoy: 0 días");
ok(diasDeAtraso(d(2026, 12, 20), d(2026, 11, 1), HOY) === -10, "vence en 10 días: negativo");
ok(
  diasDeAtraso(null, d(2026, 12, 1), HOY) === 9,
  "sin vencimiento se usa la emisión (contado vence al emitir)",
);

// --- tramos -----------------------------------------------------------------

ok(tramoDeAtraso(-5) === "alDia", "faltando 5 días está al día");
ok(tramoDeAtraso(0) === "alDia", "el día del vencimiento está al día");
ok(tramoDeAtraso(1) === "t1a30", "un día de atraso entra en 1-30");
ok(tramoDeAtraso(30) === "t1a30", "30 días sigue en 1-30");
ok(tramoDeAtraso(31) === "t31a60", "31 pasa a 31-60");
ok(tramoDeAtraso(90) === "t61a90", "90 todavía es 61-90");
ok(tramoDeAtraso(91) === "mas90", "91 cae en +90");
ok(tramoDeAtraso(5000) === "mas90", "una deuda vieja de verdad cae en +90");

// --- saldo de un cargo ------------------------------------------------------

const impago = saldoDeCargo(cargo({ id: "a", fechaVtoPago: d(2026, 12, 1) }), HOY);
ok(impago.saldo === 121000, `impago mantiene el total (${impago.saldo})`);
ok(impago.estadoCobro === "IMPAGO", "estado IMPAGO");
ok(impago.tramo === "t1a30", "9 días de atraso → tramo 1-30");

const parcial = saldoDeCargo(cargo({ id: "b", imputado: 50000 }), HOY);
ok(parcial.saldo === 71000, `cobro parcial deja saldo 71000 (${parcial.saldo})`);
ok(parcial.estadoCobro === "PARCIAL", "estado PARCIAL");

const cobrado = saldoDeCargo(cargo({ id: "c", imputado: 121000 }), HOY);
ok(cobrado.saldo === 0, "cobrado completo deja saldo 0");
ok(cobrado.estadoCobro === "COBRADO", "estado COBRADO");

// Una nota de crédito parcial baja la deuda igual que un cobro
const acreditado = saldoDeCargo(cargo({ id: "d", acreditado: 21000, imputado: 50000 }), HOY);
ok(acreditado.saldo === 50000, `nota parcial + cobro parcial → 50000 (${acreditado.saldo})`);
ok(acreditado.estadoCobro === "PARCIAL", "con nota parcial queda PARCIAL");

// Centavos: un redondeo no debe dejar deuda fantasma
const centavos = saldoDeCargo(cargo({ id: "e", importeTotal: 1000.01, imputado: 1000 }), HOY);
ok(centavos.estadoCobro === "COBRADO", `un centavo de diferencia cuenta como cobrado`);

// --- antigüedad -------------------------------------------------------------

const cargos = saldosDeCargos(
  [
    cargo({ id: "v1", importeTotal: 100, fechaVtoPago: d(2026, 12, 31) }), // al día
    cargo({ id: "v2", importeTotal: 200, fechaVtoPago: d(2026, 12, 1) }), //  9 días
    cargo({ id: "v3", importeTotal: 400, fechaVtoPago: d(2026, 10, 15) }), // 56 días
    cargo({ id: "v4", importeTotal: 800, fechaVtoPago: d(2026, 9, 20) }), //  81 días
    cargo({ id: "v5", importeTotal: 1600, fechaVtoPago: d(2026, 5, 1) }), // +90
    cargo({ id: "v6", importeTotal: 3200, fechaVtoPago: d(2026, 5, 1), imputado: 3200 }), // cobrada
  ],
  HOY,
);
const a = resumirAntiguedad(cargos);
ok(a.alDia === 100, `al día 100 (${a.alDia})`);
ok(a.t1a30 === 200, `1-30 → 200 (${a.t1a30})`);
ok(a.t31a60 === 400, `31-60 → 400 (${a.t31a60})`);
ok(a.t61a90 === 800, `61-90 → 800 (${a.t61a90})`);
ok(a.mas90 === 1600, `+90 → 1600 (${a.mas90})`);
ok(a.total === 3100, `total 3100, sin contar la cobrada (${a.total})`);
ok(a.vencido === 3000, `vencido 3000 = total menos lo que está al día (${a.vencido})`);
ok(
  a.alDia + a.t1a30 + a.t31a60 + a.t61a90 + a.mas90 === a.total,
  "los tramos suman exactamente el total",
);

// --- saldo del cliente ------------------------------------------------------

const sc = saldoDeCliente(cargos, 500);
ok(sc.pendiente === 3100, `pendiente 3100 (${sc.pendiente})`);
ok(sc.aCuenta === 500, "a cuenta 500");
ok(sc.saldo === 2600, `saldo = pendiente − a cuenta = 2600 (${sc.saldo})`);

// Un cliente que pagó de más queda con saldo negativo, no con deuda
const aFavor = saldoDeCliente(saldosDeCargos([cargo({ id: "x", importeTotal: 1000 })], HOY), 1500);
ok(aFavor.saldo === -500, `pagó 500 de más → saldo -500 (${aFavor.saldo})`);

// --- imputación automática --------------------------------------------------

const pendientes: CargoConSaldo[] = saldosDeCargos(
  [
    cargo({ id: "f1", importeTotal: 1000, fechaVtoPago: d(2026, 8, 1) }),
    cargo({ id: "f2", importeTotal: 2000, fechaVtoPago: d(2026, 9, 1) }),
    cargo({ id: "f3", importeTotal: 3000, fechaVtoPago: d(2026, 10, 1) }),
  ],
  HOY,
);

const exacto = imputarAutomatico(pendientes, 1000);
ok(exacto.length === 1 && exacto[0].comprobanteId === "f1", "paga primero la más vieja");
ok(exacto[0].importe === 1000, "por el importe exacto");

const cruza = imputarAutomatico(pendientes, 2500);
ok(cruza.length === 2, `2500 alcanza para dos facturas (${cruza.length})`);
ok(cruza[0].importe === 1000 && cruza[1].importe === 1500, "la segunda queda parcial en 1500");
ok(
  cruza.reduce((s, i) => s + i.importe, 0) === 2500,
  "la suma imputada es igual al importe del cobro",
);

const sobra = imputarAutomatico(pendientes, 10000);
ok(sobra.length === 3, "con 10000 cubre las tres");
ok(sobra.reduce((s, i) => s + i.importe, 0) === 6000, "y sólo imputa 6000: el resto va a cuenta");

ok(imputarAutomatico([], 5000).length === 0, "sin facturas pendientes no imputa nada");

// El orden es por vencimiento, no por el orden en que vinieron
const desordenado = imputarAutomatico([pendientes[2], pendientes[0], pendientes[1]], 1500);
ok(desordenado[0].comprobanteId === "f1", "ordena por vencimiento aunque lleguen desordenadas");

// --- validación de imputaciones manuales ------------------------------------

ok(
  validarImputaciones(pendientes, [{ comprobanteId: "f1", importe: 1000 }], 1000) === null,
  "una imputación exacta es válida",
);
ok(
  validarImputaciones(pendientes, [{ comprobanteId: "f1", importe: 1500 }], 2000) !== null,
  "no se puede imputar más de lo que debe la factura",
);
ok(
  validarImputaciones(
    pendientes,
    [
      { comprobanteId: "f1", importe: 1000 },
      { comprobanteId: "f2", importe: 2000 },
    ],
    1500,
  ) !== null,
  "no se puede imputar más que el importe del cobro",
);
ok(
  validarImputaciones(pendientes, [{ comprobanteId: "ajeno", importe: 10 }], 100) !== null,
  "no se puede imputar a un comprobante de otro cliente",
);
ok(
  validarImputaciones(pendientes, [{ comprobanteId: "f1", importe: -10 }], 100) !== null,
  "no se aceptan importes negativos",
);
ok(
  validarImputaciones(pendientes, [], 5000) === null,
  "un cobro sin imputar es válido: queda a cuenta",
);

// --- cuenta corriente -------------------------------------------------------

const cc = cuentaCorriente([
  { id: "m2", tipoMovimiento: "COBRO", fecha: d(2026, 11, 20), detalle: "Cobro", importe: -500 },
  { id: "m1", tipoMovimiento: "COMPROBANTE", fecha: d(2026, 11, 1), detalle: "FA", importe: 1000 },
  { id: "m3", tipoMovimiento: "COMPROBANTE", fecha: d(2026, 12, 1), detalle: "NC", importe: -200 },
]);
ok(cc.map((m) => m.id).join(",") === "m1,m2,m3", "ordena por fecha");
ok(cc[0].acumulado === 1000 && cc[1].acumulado === 500 && cc[2].acumulado === 300,
  `saldo corriente 1000 → 500 → 300 (${cc.map((m) => m.acumulado).join(" → ")})`);

const ccAnulado = cuentaCorriente([
  { id: "n1", tipoMovimiento: "COMPROBANTE", fecha: d(2026, 11, 1), detalle: "FA", importe: 1000 },
  {
    id: "n2",
    tipoMovimiento: "COBRO",
    fecha: d(2026, 11, 5),
    detalle: "Cobro anulado",
    importe: -1000,
    anulado: true,
  },
]);
ok(ccAnulado[1].acumulado === 1000, "un cobro anulado no mueve el saldo");

// --- días promedio de cobro -------------------------------------------------

ok(diasPromedioDeCobro([]) === null, "sin cobros no hay promedio");
ok(
  diasPromedioDeCobro([
    { fechaEmision: d(2026, 11, 1), fechaCobro: d(2026, 11, 31), importe: 1000 },
  ]) === 30,
  "un cobro a 30 días da 30",
);
// Ponderado: una factura grande cobrada rápido pesa más que una chica cobrada tarde
const ponderado = diasPromedioDeCobro([
  { fechaEmision: d(2026, 11, 1), fechaCobro: d(2026, 11, 11), importe: 9000 },
  { fechaEmision: d(2026, 11, 1), fechaCobro: d(2026, 12, 10), importe: 1000 },
]);
ok(ponderado === 13, `promedio ponderado por importe = 13 días (${ponderado})`);
ok(
  diasPromedioDeCobro([
    { fechaEmision: d(2026, 11, 10), fechaCobro: d(2026, 11, 1), importe: 100 },
  ]) === 0,
  "un cobro anterior a la emisión (anticipo) no da días negativos",
);

console.log(fallos ? `\n${fallos} fallas` : "\nTodo en orden");
process.exit(fallos ? 1 : 0);
