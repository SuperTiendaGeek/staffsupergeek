/**
 * Ficha → Publicaciones: el vínculo con Shopify (30-nov-2026).
 * Ejecutar: npm test ficha-publicaciones-shopify
 */
import { resumenPublicaciones } from "../ficha-articulo";
import type { Publicacion } from "../publicaciones";

let fallos = 0;
function assert(condicion: unknown, mensaje: string) {
  if (condicion) console.log(`✓ ${mensaje}`);
  else { fallos++; console.error(`✗ ${mensaje}`); }
}

const base: Publicacion = {
  id: "recPub1", sku: "LAP-000120", canal: "Shopify", alcance: "Producto", titulo: "Laptop", presentacion: "", descripcion: "",
  precio: 400, enlace: "", estado: "Publicado",
};

const vinculada = resumenPublicaciones({ id: "recItem" }, [{ ...base, idCanal: "gid://shopify/Product/8123", variantesIdCanal: ["gid://shopify/ProductVariant/55", "gid://shopify/ProductVariant/56"] }], { tiendaShopify: "f35bf0-3d" })[0];
assert(vinculada.shopify?.productoId === "gid://shopify/Product/8123", "anuncio vinculado → lleva el producto de Shopify");
assert(vinculada.shopify?.urlAdmin === "https://admin.shopify.com/store/f35bf0-3d/products/8123", "…y el enlace para editarlo en Shopify");
assert(vinculada.shopify?.varianteIds.join(",") === "gid://shopify/ProductVariant/55,gid://shopify/ProductVariant/56", "…y sus variantes (los colores del mismo artículo)");

const sinVinculo = resumenPublicaciones({ id: "recItem" }, [base], { tiendaShopify: "f35bf0-3d" })[0];
assert(sinVinculo.shopify?.productoId === "" && sinVinculo.shopify?.urlAdmin === "", "anuncio de Shopify sin vínculo → \"Sin vincular\"");

const otroCanal = resumenPublicaciones({ id: "recItem" }, [{ ...base, canal: "Marketplace", idCanal: "123" }])[0];
assert(otroCanal.shopify === undefined, "otros canales no llevan datos de Shopify");

const casilla = resumenPublicaciones({ id: "recItem", shopifyPublicado: true }, [])[0];
assert(casilla.origen === "casilla" && casilla.shopify?.productoId === "", "casilla vieja de Shopify → también \"Sin vincular\"");

if (fallos) {
  console.error(`\n${fallos} prueba(s) fallaron.`);
  process.exit(1);
}
console.log("\nFicha · Shopify: todo bien.");
