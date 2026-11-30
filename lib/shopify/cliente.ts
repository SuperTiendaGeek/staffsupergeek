import "server-only";

// Shopify — cliente de la API Admin GraphQL. Lo ÚNICO que habla con
// *.myshopify.com. Nada más del portal debe llamar a Shopify directamente.
//
// - Token por client_credentials: se guarda en memoria de esta instancia y se
//   renueva 5 min antes de vencer (no hay refresh token). Dos pedidos a la vez
//   comparten la misma solicitud de token.
// - Errores: HTTP, `errors` de GraphQL y límite de costo (THROTTLED, con
//   espera calculada desde extensions.cost.throttleStatus). Los `userErrors`
//   de las mutaciones los revisa quien llama (ver catalogo.ts).
// - Nunca se registra ni se devuelve el secreto ni el token.

import { configShopify } from "./config";
import { esperaPorLimite, textoErrores, tokenVigente, venceEn, type EstadoLimite } from "./reglas";

export class ErrorShopify extends Error {
  constructor(mensaje: string, readonly codigo: "config" | "token" | "http" | "graphql" | "limite" | "usuario" = "graphql") {
    super(mensaje);
    this.name = "ErrorShopify";
  }
}

type Token = { valor: string; expiraEn: number };

let tokenActual: Token | null = null;
let pidiendo: Promise<Token> | null = null;

function esperar(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function pedirToken(): Promise<Token> {
  const config = configShopify();
  if (!config.configurado) throw new Error("Shopify no está configurado en el servidor.");
  const cuerpo = new URLSearchParams({ grant_type: "client_credentials", client_id: config.clientId, client_secret: config.clientSecret });
  const respuesta = await fetch(`https://${config.dominio}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: cuerpo.toString(),
    cache: "no-store",
  });
  if (!respuesta.ok) throw new ErrorShopify(`Shopify no entregó el token (HTTP ${respuesta.status}).`, "token");
  const datos = (await respuesta.json().catch(() => ({}))) as { access_token?: unknown; expires_in?: unknown };
  const valor = typeof datos.access_token === "string" ? datos.access_token : "";
  if (!valor) throw new ErrorShopify("Shopify respondió sin token.", "token");
  return { valor, expiraEn: venceEn(datos.expires_in) };
}

async function token(forzar = false): Promise<string> {
  if (!forzar && tokenVigente(tokenActual)) return (tokenActual as Token).valor;
  if (!pidiendo) {
    pidiendo = pedirToken()
      .then((t) => { tokenActual = t; return t; })
      .finally(() => { pidiendo = null; });
  }
  return (await pidiendo).valor;
}

type RespuestaGraphQL<T> = {
  data?: T;
  errors?: Array<{ message?: string; extensions?: { code?: string } }>;
  extensions?: { cost?: { requestedQueryCost?: number; throttleStatus?: EstadoLimite } };
};

/**
 * Ejecuta una consulta o mutación. Reintenta solo lo que es seguro repetir:
 * token vencido (401, una vez), límite de costo (THROTTLED / 429) y errores 5xx.
 */
export async function shopifyGraphQL<T>(consulta: string, variables: Record<string, unknown> = {}, opciones: { intentos?: number } = {}): Promise<T> {
  const config = configShopify();
  if (!config.configurado) throw new ErrorShopify("Shopify no está configurado en el servidor.", "config");
  const maxIntentos = opciones.intentos ?? 5;
  let renovado = false;

  for (let intento = 0; intento < maxIntentos; intento++) {
    const respuesta = await fetch(`https://${config.dominio}/admin/api/${config.version}/graphql.json`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", "X-Shopify-Access-Token": await token() },
      body: JSON.stringify({ query: consulta, variables }),
      cache: "no-store",
    });

    if (respuesta.status === 401 && !renovado) {
      renovado = true;
      tokenActual = null;
      await token(true);
      intento--;
      continue;
    }
    if (respuesta.status === 429 || respuesta.status >= 500) {
      const segundos = Number(respuesta.headers.get("Retry-After"));
      await esperar(Number.isFinite(segundos) && segundos > 0 ? segundos * 1000 : esperaPorLimite(0, null, intento));
      continue;
    }
    if (!respuesta.ok) throw new ErrorShopify(`Shopify respondió HTTP ${respuesta.status}.`, "http");

    const cuerpo = (await respuesta.json()) as RespuestaGraphQL<T>;
    const limitado = cuerpo.errors?.some((e) => e.extensions?.code === "THROTTLED");
    if (limitado) {
      await esperar(esperaPorLimite(cuerpo.extensions?.cost?.requestedQueryCost ?? 0, cuerpo.extensions?.cost?.throttleStatus, intento));
      continue;
    }
    if (cuerpo.errors?.length) throw new ErrorShopify(`Shopify: ${textoErrores(cuerpo.errors)}`, "graphql");
    if (!cuerpo.data) throw new ErrorShopify("Shopify respondió sin datos.", "graphql");
    return cuerpo.data;
  }
  throw new ErrorShopify("Shopify está ocupado (límite de consultas). Intenta de nuevo en un momento.", "limite");
}
