/**
 * Shopify: guardias de seguridad (30-nov-2026).
 * - Solo lib/shopify/cliente.ts habla con *.myshopify.com.
 * - Las credenciales nunca usan prefijo público (NEXT_PUBLIC_) ni aparecen en código de cliente.
 * Ejecutar: npm test shopify
 */
import fs from "node:fs";
import path from "node:path";

let fallos = 0;
function assert(condicion: unknown, mensaje: string) {
  if (condicion) console.log(`✓ ${mensaje}`);
  else { fallos++; console.error(`✗ ${mensaje}`); }
}

function archivos(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const ruta = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" || e.name === "__tests__" ? [] : archivos(ruta);
    return /\.(ts|tsx)$/.test(e.name) ? [ruta] : [];
  });
}

const todos = [...archivos("lib"), ...archivos("app"), ...archivos("components")].map((p) => p.replace(/\\/g, "/"));
const contenido = new Map(todos.map((p) => [p, fs.readFileSync(p, "utf8")]));

const hablan = todos.filter((p) => /myshopify\.com\/admin|\/admin\/api\/\$\{|X-Shopify-Access-Token/.test(contenido.get(p) ?? ""));
assert(hablan.length === 1 && hablan[0] === "lib/shopify/cliente.ts", "solo lib/shopify/cliente.ts habla con la API de Shopify");

const publicas = todos.filter((p) => /NEXT_PUBLIC_SHOPIFY/.test(contenido.get(p) ?? ""));
assert(publicas.length === 0, "ninguna variable de Shopify con prefijo NEXT_PUBLIC_");

const leenSecreto = todos.filter((p) => (contenido.get(p) ?? "").includes("SHOPIFY_CLIENT_SECRET"));
assert(leenSecreto.length === 1 && leenSecreto[0] === "lib/shopify/config.ts", "solo config.ts lee el secreto");
assert((contenido.get("lib/shopify/config.ts") ?? "").startsWith('import "server-only"'), "config.ts es solo de servidor");
assert((contenido.get("lib/shopify/cliente.ts") ?? "").startsWith('import "server-only"'), "cliente.ts es solo de servidor");

const deCliente = todos.filter((p) => (contenido.get(p) ?? "").startsWith('"use client"'));
const importanServidor = deCliente.filter((p) => /from "@\/lib\/shopify\/(config|cliente|catalogo)"/.test(contenido.get(p) ?? ""));
assert(importanServidor.length === 0, "ningún componente de cliente importa config, cliente o catálogo de Shopify");

if (fallos) {
  console.error(`\n${fallos} prueba(s) fallaron.`);
  process.exit(1);
}
console.log("\nGuardias Shopify: todo bien.");
