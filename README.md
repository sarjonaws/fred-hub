# fred-hub

Servicio central de consulta RAG con alcance de solución: federa los artefactos `.db`
que publica el CI de cada repo (generados con [fred](../code-analyzer)) y expone el
mismo agente RAG de fred sobre todos a la vez. Las citas pasan de `archivo:línea` a
`repo/archivo:línea`.

El hub **no recomputa nada**: cada `.db` ya trae lo caro (resúmenes con Claude +
embeddings con Voyage) precalculado por su pipeline. Aquí solo se recolecta, valida
e indexa en memoria.

## Uso

```bash
fred-hub --dbs ./artefactos --port 4000
```

Requiere Node >= 22 (usa `node:sqlite`), `ANTHROPIC_API_KEY` y `VOYAGE_API_KEY` en el entorno.

## Contrato del artefacto

Cada `.db` lo produce el CI del repo correspondiente:

```bash
fred analyze . --db repo.db        # estructura + tabla meta (repo, SHA, fecha, versión)
fred summarize . --db repo.db      # resúmenes de reglas de negocio (Claude)
fred embed --db repo.db            # embeddings (Voyage)
# publicar repo.db al directorio de artefactos del hub y avisarle:
curl -X POST http://hub:4000/reload
```

La tabla `meta` (esquema v2 de fred) hace al artefacto auto-descriptivo: `repo_name`,
`commit_sha`, `branch`, `generated_at`, `schema_version`. Los artefactos legacy (sin
`meta`) se aceptan con aviso usando el nombre de archivo como repo. Se excluyen (con
aviso) los que no tienen resúmenes o embeddings, y los de esquema más nuevo que el
soportado. Los nombres de repo deben ser únicos (`fred analyze --repo <name>` para
desambiguar).

## Endpoints

| Método | Ruta      | Descripción |
|--------|-----------|-------------|
| GET    | `/health` | `{ ok, repos }` |
| GET    | `/repos`  | Inventario: repo, SHA, rama, fecha de generación, conteos + warnings del escaneo |
| POST   | `/chat`   | `{ question, session_id? }` → `{ answer, session_id, usage }` (mismo contrato que `fred serve`; sesiones en memoria) |
| POST   | `/reload` | Re-escanea el directorio de artefactos sin reiniciar (conserva las sesiones) |

## Limitaciones del MVP

- Sin autenticación (pensado para red interna).
- Sesiones en memoria (se pierden al reiniciar).
- **Windows:** el hub mantiene los `.db` abiertos y el sistema bloquea el archivo, así
  que no se puede reemplazar un artefacto con el hub corriendo (hay que detenerlo).
  En Linux (el despliegue real) `cp` sobre el archivo + `POST /reload` funciona.
- Las llamadas **entre** repos (HTTP, colas, DB compartida) no están en el grafo:
  cada `.db` solo conoce sus llamadas internas. Elevar esos contratos es el siguiente
  paso del roadmap (ver CLAUDE.md de fred).
