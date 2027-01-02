# Contributing to Keepsake

Thanks for your interest. Keepsake is a small, evidence-first storytelling app:
objects speak in first person, but they may only remember what their owner
actually told them. Contributions that protect that promise are especially
welcome.

## Ground rules

- **Truthfulness first.** Never weaken the evidence checks in
  `src/services/modelValidation.ts` or `src/services/storyVerifier.ts` to make
  output "sound better". A story that invents a name, date, or feeling is a bug.
- **No secrets in the repo.** API keys belong in Lambda environment variables
  (SAM `NoEcho` parameters) or your shell, never in code, docs, or issues.
- **Frontend stays key-free.** Nothing secret may be read from `VITE_*`
  variables; they are bundled into client JavaScript.

## Development

```bash
npm ci
npm test          # vitest suite (frontend + backend handler tests)
npm run lint
npm run build
npm --prefix backend run build   # typecheck + bundle Lambda handler
```

The app runs in Local Simulation Mode with no configuration. To exercise the
real backend locally, see `docs/AWS_DEPLOYMENT.md` and
`backend/scripts/local-api.ts`. The model provider is switchable:
`MODEL_PROVIDER=qwen` (the default: Alibaba Cloud Qwen, US (Virginia) only, needs
the `QWEN_*` variables in `backend/template.yaml`) or `MODEL_PROVIDER=bedrock`
(Amazon Bedrock via IAM). Without a complete provider setup, AI is off.

## Pull requests

1. Fork, branch from `main`, keep the change focused.
2. Add or update tests for behavior changes; `npm test` must pass.
3. Describe what changed and how you verified it. Screenshots help for UI work.
4. By contributing, you agree your contribution is licensed under the MIT
   License in this repository.

## Reporting issues

Use the issue templates. For story-quality problems, include the object type
and the exact invented or wrong detail (redact anything personal first).
