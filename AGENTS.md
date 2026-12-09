# AGENTS.md - Rules for Coding Agents

Instructions for any coding agent working in this repo. Humans are welcome to read them too, they describe how the code is meant to look.

## The Project

A small payment requests API. The code stays thin and most of the effort goes into running it well: containers, CI, Kubernetes, Terraform, observability and failure testing.

Stack: Node.js 26 with TypeScript, Fastify, Vitest, ESLint. DynamoDB (DynamoDB Local in development) behind a store interface. Docker, GitHub Actions, Kubernetes (kind locally), OpenTofu or Terraform.

## Keep It Simple

- Choose the simplest thing that fully solves the need. Complexity has to earn its place, with the reason written down.
- Standard tools with standard settings. Add a dependency only when the platform or an existing one cannot do the job.
- No abstractions for things that exist once. No code for problems nobody has asked about yet.
- Short functions, clear names. Comments explain why, not what.

## Dev and Production Stay Apart

- Production artifacts (the image, base manifests, Terraform) hold only what production runs.
- Dev tools, emulators, seed and table scripts and fake credentials live in dev-only places: the overlay, compose files, `scripts/dev/`. They are never copied into the production image.
- Dev behaviour is switched on by the overlay or environment variables. The base works unchanged against the real services.
- Anything that must cross needs a written reason in the README.

## Layout

One job per folder, so a person or an agent can review each part on its own.

| Path | Holds | Must not |
|---|---|---|
| `src/domain/` | Plain functions for the rules: states, money, idempotency | Import HTTP, database or config code |
| `src/store/` | The store interface and its implementations (memory, DynamoDB) | Hold business rules |
| `src/http/` | Fastify routes, JSON schemas, auth | Hold business rules, it calls `domain` |
| `src/config.ts` | The only place that reads environment variables | |
| `test/` | Vitest tests, unit and HTTP | |
| `deploy/` | Kubernetes manifests | |
| `infra/` | Terraform | |

## Rules That Must Hold

- Money is integer cents. Never floats.
- Only allowed state changes (`new` to `paid`, `new` to `expired`, and `new` or `paid` to `cancelled` within 24 hours of creation). Anything else returns a clear error code.
- Idempotency: the same key returns the saved response. The same key with a different body is rejected.
- Every input is validated with a schema at the edge.
- The API key is compared in constant time. No secrets in code, logs or the repo.
- The container runs as a non-root user.

## How to Work

- Propose before building anything larger than a small change, with the reason in one or two sentences. Name the simpler option if there is one.
- Record every real decision in the README under Decisions and Trade-offs.
- One commit per tested change, with a plain message saying what changed. Run lint and tests before each commit. Never push without being asked.
- Do not add features outside the current task.

## Writing

Applies to the README, comments and commit messages.

- No contractions, no semicolons, no em or en dashes.
- Headings in Title Case. Titles use a spaced hyphen ("Name - Description").
- Be accurate. Do not claim more than the code does.
- Keep it generic: no people, places, company names, hostnames, addresses or private paths.
