// Datos públicos de la tienda (dueño, 12-nov-2026). Los usa la página del
// cliente (enlace del pedido) y sus mensajes de WhatsApp. Un solo lugar: si
// cambia el horario o la cuenta, se cambia aquí.

export const TIENDA = {
  nombre: "SUPER GEEK",
  direccion: "Vicente Ramón Roca y Cristóbal Colón",
  ciudad: "Otavalo",
  horario: ["Lun–Vie 9:30–13:00 · 14:30–18:00", "Sáb 9:00–14:00"],
  mapa: "https://www.google.com/maps/search/?api=1&query=" +
    encodeURIComponent("Vicente Ramón Roca y Cristóbal Colón, Otavalo, Ecuador"),
  /** WhatsApp de la tienda (el mismo de los anuncios y avisos). */
  whatsapp: "593968808149",
  banco: {
    nombre: "Banco Pichincha",
    tipo: "Ahorros",
    numero: "2206476693",
    titular: "ALEXIS RUBÉN BOLAÑOS FLORES",
    ruc: "1003710272001",
    correo: "pagos@supertiendageek.com",
  },
} as const;

/** Mensaje para enviar por WhatsApp el comprobante de una transferencia de una orden. */
export function mensajeTransferenciaOrden(input: { nombre: string; orden: string; monto: number }): string {
  const quien = input.nombre.trim() ? `Hola, soy ${input.nombre.trim()}.` : "Hola.";
  const monto = `$${(Math.round(input.monto * 100) / 100).toFixed(2).replace(/\.00$/, "")}`;
  return `${quien} Te envío el comprobante de la transferencia de mi orden N° ${input.orden} por ${monto}.`;
}

/** Enlace de WhatsApp a la tienda con el mensaje ya escrito. */
export function whatsappTienda(mensaje: string): string {
  return `https://wa.me/${TIENDA.whatsapp}?text=${encodeURIComponent(mensaje)}`;
}
