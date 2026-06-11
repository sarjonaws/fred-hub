#!/usr/bin/env node
/**
 * fred-hub: servicio de consulta RAG con alcance de solución (multi-repo).
 * Federa los artefactos .db de un directorio (cada uno publicado por el CI de
 * un repo) y expone el mismo agente RAG de fred sobre todos a la vez.
 *
 *   fred-hub --dbs ./artefactos --port 4000
 *
 *   GET  /health  -> { ok, repos }
 *   GET  /repos   -> inventario (repo, SHA, frescura) + warnings del escaneo
 *   POST /chat    -> { question, session_id? } -> { answer, session_id, usage }
 *   POST /reload  -> re-escanea el directorio (el CI copia el .db y llama aquí)
 */
import { Command } from "commander";
import express from "express";
import { randomUUID } from "node:crypto";
import { RagAgent, type AskResult } from "@sarjonaws/fred";
import { scanArtifacts, type ScanResult } from "./registry.js";

const program = new Command();
program
  .name("fred-hub")
  .description("Hub multi-repo de fred: RAG global sobre los artefactos .db de cada CI")
  .requiredOption("--dbs <dir>", "directorio con los artefactos .db")
  .option("--port <n>", "puerto HTTP", "4000")
  .option("--model <model>", "modelo de Claude para el agente")
  .action((opts) => serve(opts.dbs, Number(opts.port), opts.model));

function buildAgent(dir: string, model?: string): { agent: RagAgent; scan: ScanResult } {
  const scan = scanArtifacts(dir);
  for (const w of scan.warnings) console.warn(`  aviso: ${w}`);
  if (!scan.sources.length)
    throw new Error(`Ningún artefacto utilizable en ${dir}. Cada .db necesita resúmenes y embeddings.`);
  const agent = new RagAgent({ sources: scan.sources, model });
  return { agent, scan };
}

function serve(dir: string, port: number, model?: string) {
  let { agent, scan } = buildAgent(dir, model);
  // El historial de sesión son mensajes; sobrevive a un reload (las citas viejas siguen siendo texto válido)
  const sessions = new Map<string, AskResult["history"]>();
  const app = express();
  app.use(express.json());

  app.get("/health", (_req, res) => {
    res.json({ ok: true, repos: scan.repos.length });
  });

  app.get("/repos", (_req, res) => {
    res.json({ repos: scan.repos, warnings: scan.warnings });
  });

  app.post("/chat", async (req, res) => {
    const { question, session_id } = req.body ?? {};
    if (typeof question !== "string" || !question.trim())
      return res.status(400).json({ error: "Falta el campo 'question' (string)." });

    const id = typeof session_id === "string" && sessions.has(session_id) ? session_id : randomUUID();
    try {
      const result = await agent.ask(question, sessions.get(id) ?? [], {
        onTool: (name, input) =>
          console.log(`  [${id.slice(0, 8)}] herramienta: ${name} ${JSON.stringify(input)}`),
      });
      sessions.set(id, result.history);
      res.json({ answer: result.answer, session_id: id, usage: result.usage });
    } catch (e) {
      console.error(e);
      res.status(500).json({ error: e instanceof Error ? e.message : String(e) });
    }
  });

  app.post("/reload", (_req, res) => {
    try {
      const next = buildAgent(dir, model);
      agent.close();
      agent = next.agent;
      scan = next.scan;
      console.log(`Recargado: ${scan.repos.length} repos.`);
      res.json({ ok: true, repos: scan.repos, warnings: scan.warnings });
    } catch (e) {
      // El agente anterior sigue sirviendo si el re-escaneo falla
      res.status(500).json({ error: e instanceof Error ? e.message : String(e) });
    }
  });

  app.listen(port, () => {
    console.log(`fred-hub escuchando en http://localhost:${port}`);
    console.log(`  Artefactos: ${dir}`);
    for (const r of scan.repos)
      console.log(`  - ${r.repo}${r.commitSha ? ` @ ${r.commitSha.slice(0, 8)}` : ""}${r.generatedAt ? ` (${r.generatedAt})` : ""}`);
  });
}

program.parseAsync().catch((e: unknown) => {
  console.error(`Error: ${e instanceof Error ? e.message : e}`);
  process.exitCode = 1;
});
