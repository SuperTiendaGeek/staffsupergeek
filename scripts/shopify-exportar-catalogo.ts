/**
 * Shopify — exporta el catálogo (SOLO LECTURA) · 30-nov-2026.
 *
 * Lee todos los productos y variantes de SUPER TIENDA GEEK con las
 * credenciales de .env.local y los guarda en private/shopify/catalogo.json
 * (carpeta privada, fuera de Git). No modifica nada en Shopify ni en Airtable,
 * y nunca imprime el secreto ni el token.
 *
 * Sirve para comprobar la conexión y para afinar el emparejador con datos
 * reales antes de vincular.
 *
 * USO
 *   NODE_OPTIONS="--conditions react-server" npx tsx scripts/shopify-exportar-catalogo.ts
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

async function cargarEnvLocal(): Promise<void> {
  const raw = await readFile(path.join(process.cwd(), ".env.local"), "utf8").catch(() => "");
  for (const linea of raw.split(/\r?\n/)) {
    const limpia = linea.trim();
    if (!limpia || limpia.startsWith("#")) continue;
    const corte = limpia.indexOf("=");
    if (corte < 1) continue;
    const clave = limpia.slice(0, corte).trim();
    let valor = limpia.slice(corte + 1).trim();
    if ((valor.startsWith('"') && valor.endsWith('"')) || (valor.startsWith("'") && valor.endsWith("'"))) valor = valor.slice(1, -1);
    process.env[clave] ||= valor;
  }
}

async function main(): Promise<void> {
  await cargarEnvLocal();
  const { leerCatalogoShopify } = await import("../lib/shopify/catalogo");
  const inicio = Date.now();
  const productos = await leerCatalogoShopify({ fresco: true });
  const variantes = productos.flatMap((p) => p.variantes);

  const carpeta = path.join(process.cwd(), "private", "shopify");
  await mkdir(carpeta, { recursive: true });
  const archivo = path.join(carpeta, "catalogo.json");
  await writeFile(archivo, JSON.stringify({ leidoEn: new Date().toISOString(), productos }, null, 1), "utf8");

  const porEstado = new Map<string, number>();
  for (const p of productos) porEstado.set(p.estado, (porEstado.get(p.estado) ?? 0) + 1);
  const skus = variantes.map((v) => v.sku.toUpperCase()).filter(Boolean);
  const repetidos = skus.filter((s, i) => skus.indexOf(s) !== i);
  const conFormatoPortal = skus.filter((s) => /^[A-Z]{3}-\d{6}$/.test(s));

  console.log(`Leído en ${((Date.now() - inicio) / 1000).toFixed(1)} s`);
  console.log(`Productos: ${productos.length} · variantes: ${variantes.length}`);
  console.log(`Por estado: ${[...porEstado].map(([e, n]) => `${e} ${n}`).join(" · ")}`);
  console.log(`En la tienda online: ${productos.filter((p) => p.enTiendaOnline).length}`);
  console.log(`Variantes con SKU: ${skus.length} (con formato del portal, p. ej. LAP-000123: ${conFormatoPortal.length}) · SKU repetidos: ${new Set(repetidos).size}`);
  const activas = productos.filter((p) => p.estado !== "ARCHIVED").flatMap((p) => p.variantes);
  console.log(`Activas que venden sin stock («Continuar vendiendo cuando esté agotado»): ${activas.filter((v) => v.vendeSinStock).length} de ${activas.length}`);
  console.log(`Guardado en ${path.relative(process.cwd(), archivo)}`);
}

main().catch((error) => {
  console.error("No se pudo leer Shopify:", error instanceof Error ? error.message : error);
  process.exit(1);
});
