/**
 * Shopify: filas de la pantalla de vínculos (variantes agrupadas por SKU).
 * Ejecutar: npm test shopify
 */
import type { Candidato, ResultadoEmparejamiento } from "../emparejar";
import { agruparFilas, type VarianteFila } from "../filas";

let fallos = 0;
function assert(condicion: unknown, mensaje: string) {
  if (condicion) console.log(`✓ ${mensaje}`);
  else { fallos++; console.error(`✗ ${mensaje}`); }
}

const v = (id: string, titulo: string, sku: string, stock = 1): VarianteFila => ({ id, titulo, sku, precio: 25, stock, vendeSinStock: false, inventarioId: `inv-${id}` });
const cand = (sku: string, puntaje = 1): Candidato => ({ sku, puntaje, motivo: "sku", nombre: sku, precio: 25, stock: 1 });
const seguro = (id: string, sku: string, skuCorrecto = true): ResultadoEmparejamiento => ({ productoId: "p", varianteId: id, estado: "seguro", candidatos: [cand(sku)], skuCorrecto });
const vinculado = (id: string, sku: string): ResultadoEmparejamiento => ({ productoId: "p", varianteId: id, estado: "vinculado", vinculadoA: sku, candidatos: [], skuCorrecto: true });

// ACC-000142: 5 colores del mismo artículo → UNA fila.
{
  const colores = ["Galaxia", "Blanco", "Negro", "Blanco con rayas", "Negro con rayas"].map((c, i) => v(`v${i}`, `Color ${c}`, "ACC-000142", i ? 1 : 21));
  const r = new Map(colores.map((x) => [x.id, seguro(x.id, "ACC-000142")]));
  const filas = agruparFilas([{ id: "p1", titulo: "Controles NexiGo", variantes: colores }], (id) => r.get(id)!);
  assert(filas.length === 1 && filas[0].variantes.length === 5, "los 5 colores van en una sola fila");
  assert(filas[0].resultado.estado === "seguro" && filas[0].resultado.candidatos[0].sku === "ACC-000142", "…lista para vincular a ACC-000142");

  // Galaxia ya vinculado (antes del arreglo): los otros 4 siguen en la misma fila, con aviso.
  r.set("v0", vinculado("v0", "ACC-000142"));
  const mixtas = agruparFilas([{ id: "p1", titulo: "Controles NexiGo", variantes: colores }], (id) => r.get(id)!);
  assert(mixtas.length === 1 && mixtas[0].resultado.estado === "seguro", "con un color ya vinculado, sigue siendo una fila por vincular");
  assert(mixtas[0].resultado.aviso === "1 de 5 variantes ya vinculadas.", "…y dice cuántas faltan");

  for (const x of colores) r.set(x.id, vinculado(x.id, "ACC-000142"));
  const todas = agruparFilas([{ id: "p1", titulo: "Controles NexiGo", variantes: colores }], (id) => r.get(id)!);
  assert(todas.length === 1 && todas[0].resultado.estado === "vinculado" && todas[0].resultado.vinculadoA === "ACC-000142", "todos los colores vinculados → una fila vinculada");
}

// Un producto con variantes que son SKU distintos del portal → filas separadas.
{
  const vs = [v("a", "Unidad 1", "DES-000031"), v("b", "Unidad 2", "DES-000032")];
  const r = new Map([["a", seguro("a", "DES-000031")], ["b", seguro("b", "DES-000032")]]);
  const filas = agruparFilas([{ id: "p2", titulo: "Datto S4X", variantes: vs }], (id) => r.get(id)!);
  assert(filas.length === 2 && filas.every((f) => f.variantes.length === 1), "variantes con SKU distintos del portal → una fila cada una");
}

// Una variante que hay que revisar arrastra a toda su fila a "Por revisar".
{
  const vs = [v("a", "Rojo", "X"), v("b", "Azul", "Y")];
  const r = new Map<string, ResultadoEmparejamiento>([["a", seguro("a", "OTR-000001")], ["b", { ...seguro("b", "OTR-000001", false), estado: "revisar", aviso: "Hay otro artículo igual de parecido." }]]);
  const filas = agruparFilas([{ id: "p3", titulo: "Algo", variantes: vs }], (id) => r.get(id)!);
  assert(filas.length === 1 && filas[0].resultado.estado === "revisar" && filas[0].resultado.aviso === "Hay otro artículo igual de parecido.", "si una variante del grupo se revisa, la fila se revisa");
  assert(filas[0].resultado.skuCorrecto === false, "si una variante tiene otro SKU, la fila no está con el SKU correcto");
}

if (fallos) {
  console.error(`\n${fallos} prueba(s) fallaron.`);
  process.exit(1);
}
console.log("\nFilas Shopify: todo bien.");
