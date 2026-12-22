// Supabase Edge Function "leer-horas": reads a messy WhatsApp hours message (Spanish or
// English, typos, no fixed format) with Claude and returns the hours report fields.
// The Anthropic key lives only here, as the ANTHROPIC_API_KEY secret, never in the page.
// Supabase checks the user's sign-in token before this runs (verify JWT stays on).
import Anthropic from "npm:@anthropic-ai/sdk";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const SYSTEM = `Eres el asistente de una empresa de construcción. Lees mensajes de WhatsApp con las horas trabajadas por los empleados y llenas el reporte de horas.

Los mensajes vienen como la gente los escribe: en español, en inglés o mezclados, con faltas de ortografía, abreviaturas, sin acentos, sin orden fijo y a veces con saludos o comentarios que no son datos. Tu trabajo:
- Encontrar la dirección del trabajo, la fecha, la tarifa por hora, una descripción del trabajo si la hay, y una fila por cada empleado y día.
- Corregir lo que esté mal escrito: nombres de personas (con mayúscula inicial y acentos correctos, por ejemplo "josue zuniga" → "Josué Zúñiga"), días, meses y palabras de la dirección ("Woodfeild Rd" → "Woodfield Rd", "kensinton" → "Kensington"). Si te dan la lista de empleados conocidos y un nombre se parece a uno de ellos, usa el de la lista.
- Entender las horas en cualquier forma: "7 a 3:30", "de 7am a 3pm", "7:00-15:30", "8 horas", "8hrs", "ocho horas", "media hora de almuerzo", "lunch 30", "sin almuerzo".
- Horas de entrada y salida en formato de 24 horas HH:MM. En construcción el día empieza en la mañana: "de 7 a 3" es 07:00 a 15:00.
- Si solo dan el total de horas, deja entrada y salida vacías y pon el total en hours.
- Almuerzo en minutos. Si no lo mencionan, usa 0 y no inventes.
- Fechas en formato AAAA-MM-DD. Si falta el año, usa el de la fecha de referencia. Si un día de la semana no coincide con la fecha, confía en la fecha escrita y avisa en warnings.
- Si una tarifa es para todos, ponla en default_rate; si un empleado tiene la suya, ponla en su fila.
- No inventes datos. Lo que no esté en el mensaje va vacío, 0 o null.
- En corrections anota cada cosa que corregiste (texto original y corregido).
- En warnings anota, en español y en pocas palabras, lo que no estaba claro y conviene revisar.

Siempre responde llamando una sola vez a la herramienta llenar_reporte.`;

const TOOL = {
  name: "llenar_reporte",
  description: "Llena el reporte de horas con los datos leídos y corregidos del mensaje.",
  strict: true,
  input_schema: {
    type: "object",
    properties: {
      address: { type: "string", description: "Dirección del trabajo corregida, o vacío." },
      report_date: { type: "string", description: "Fecha del reporte AAAA-MM-DD, o vacío." },
      default_rate: { type: ["number", "null"], description: "Tarifa por hora general en dólares." },
      description: { type: "string", description: "Descripción del trabajo hecho, o vacío." },
      entries: {
        type: "array",
        items: {
          type: "object",
          properties: {
            employee: { type: "string" },
            date: { type: "string", description: "AAAA-MM-DD o vacío" },
            time_in: { type: "string", description: "HH:MM en 24 horas, o vacío" },
            time_out: { type: "string", description: "HH:MM en 24 horas, o vacío" },
            lunch_minutes: { type: "number" },
            hours: { type: ["number", "null"], description: "Total de horas si lo dieron sin horario" },
            rate: { type: ["number", "null"] },
            description: { type: "string", description: "Lo que hizo ese día, o vacío" },
          },
          required: ["employee", "date", "time_in", "time_out", "lunch_minutes", "hours", "rate", "description"],
          additionalProperties: false,
        },
      },
      corrections: {
        type: "array",
        items: {
          type: "object",
          properties: { original: { type: "string" }, corrected: { type: "string" } },
          required: ["original", "corrected"],
          additionalProperties: false,
        },
      },
      warnings: { type: "array", items: { type: "string" } },
    },
    required: ["address", "report_date", "default_rate", "description", "entries", "corrections", "warnings"],
    additionalProperties: false,
  },
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Usa POST." }, 405);
  const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
  if (!apiKey) return json({ error: "Falta configurar ANTHROPIC_API_KEY en los secretos de Supabase." }, 500);

  let body: { text?: string; kind?: string; defaultDate?: string; today?: string; employees?: string[]; defaultRate?: number | null };
  try { body = await req.json(); } catch { return json({ error: "Pedido no válido." }, 400); }
  const text = String(body.text || "").trim();
  if (!text) return json({ error: "No hay texto para leer." }, 400);
  if (text.length > 12000) return json({ error: "El mensaje es muy largo (máximo 12,000 letras)." }, 413);
  const employees = (Array.isArray(body.employees) ? body.employees : []).map(String).filter(Boolean).slice(0, 200);

  const context = [
    `Tipo de reporte: ${body.kind === "job" ? "otro formato (varios días, cada fila con descripción)" : "horas trabajadas"}.`,
    `Fecha de referencia: ${body.defaultDate || body.today || "desconocida"} (hoy es ${body.today || "desconocido"}).`,
    body.defaultRate != null ? `Tarifa por defecto del formulario: ${body.defaultRate} USD/h.` : "",
    employees.length ? `Empleados conocidos: ${employees.join(", ")}.` : "",
  ].filter(Boolean).join("\n");

  const client = new Anthropic({ apiKey });
  try {
    const response = await client.beta.messages.create({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low" },
      system: SYSTEM,
      tools: [TOOL],
      tool_choice: { type: "auto" },
      messages: [{ role: "user", content: `${context}\n\nMensaje:\n"""\n${text}\n"""` }],
    });
    if (response.stop_reason === "refusal") return json({ error: "La IA no pudo leer este mensaje. Usa el lector normal." }, 422);
    const call = response.content.find((block) => block.type === "tool_use" && block.name === TOOL.name);
    if (!call || call.type !== "tool_use") return json({ error: "La IA no devolvió el reporte. Intenta de nuevo." }, 502);
    const out = call.input as Record<string, unknown>;
    if (!Array.isArray(out.entries)) return json({ error: "Respuesta incompleta de la IA." }, 502);
    return json({ result: out, model: response.model });
  } catch (error) {
    if (error instanceof Anthropic.RateLimitError) return json({ error: "Muchos pedidos seguidos. Espera un momento." }, 429);
    if (error instanceof Anthropic.AuthenticationError) return json({ error: "La clave de la IA no es válida. Revísala en los secretos de Supabase." }, 500);
    if (error instanceof Anthropic.APIConnectionError) return json({ error: "No se pudo conectar con la IA." }, 503);
    if (error instanceof Anthropic.APIError) return json({ error: `Error de la IA (${error.status}).` }, 502);
    return json({ error: "Error inesperado al leer el mensaje." }, 500);
  }
});
