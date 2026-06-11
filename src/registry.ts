/**
 * Escaneo del directorio de artefactos: cada .db es el artefacto que publica el
 * CI de un repo (analyze + summarize + embed ya corridos). Aquí solo se inspecciona
 * y valida; el hub nunca recomputa nada.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { readMeta, SCHEMA_VERSION, type RagSource } from "@sarjonaws/fred";

export interface RepoInfo {
  repo: string;
  dbPath: string;
  commitSha?: string;
  branch?: string;
  generatedAt?: string;
  schemaVersion: number; // 1 = legacy (sin tabla meta)
  summaries: number;
  embeddings: number;
}

export interface ScanResult {
  sources: RagSource[];
  repos: RepoInfo[];
  warnings: string[];
}

function count(db: DatabaseSync, table: string): number {
  try {
    return Number((db.prepare(`SELECT COUNT(*) c FROM ${table}`).get() as any).c);
  } catch {
    return 0; // la tabla no existe
  }
}

export function scanArtifacts(dir: string): ScanResult {
  if (!fs.existsSync(dir)) throw new Error(`No existe el directorio de artefactos: ${dir}`);
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".db"))
    .map((f) => path.join(dir, f));

  const repos: RepoInfo[] = [];
  const warnings: string[] = [];

  for (const dbPath of files) {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const meta = readMeta(db);
      const legacy = !meta.repo_name;
      const repo = meta.repo_name ?? path.basename(dbPath, ".db");
      const schemaVersion = meta.schema_version ? Number(meta.schema_version) : 1;
      const summaries = count(db, "summaries");
      const embeddings = count(db, "embeddings");

      if (schemaVersion > SCHEMA_VERSION) {
        warnings.push(`${path.basename(dbPath)}: esquema v${schemaVersion} > v${SCHEMA_VERSION} soportada — excluida (actualiza fred-hub).`);
        continue;
      }
      if (!summaries || !embeddings) {
        warnings.push(`${path.basename(dbPath)}: sin ${!summaries ? "resúmenes" : "embeddings"} — excluida (el CI debe correr summarize y embed).`);
        continue;
      }
      if (legacy)
        warnings.push(`${path.basename(dbPath)}: artefacto legacy sin tabla meta — usando el nombre de archivo como repo ("${repo}").`);

      repos.push({
        repo,
        dbPath,
        commitSha: meta.commit_sha,
        branch: meta.branch,
        generatedAt: meta.generated_at,
        schemaVersion,
        summaries,
        embeddings,
      });
    } finally {
      db.close();
    }
  }

  const seen = new Map<string, string>();
  for (const r of repos) {
    const prev = seen.get(r.repo);
    if (prev)
      throw new Error(`Nombre de repo duplicado "${r.repo}" en ${path.basename(prev)} y ${path.basename(r.dbPath)}. Usa --repo en analyze para distinguirlos.`);
    seen.set(r.repo, r.dbPath);
  }

  return {
    sources: repos.map((r) => ({ repo: r.repo, dbPath: r.dbPath })),
    repos,
    warnings,
  };
}
