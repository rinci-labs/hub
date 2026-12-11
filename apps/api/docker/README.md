# Container entry shims

The API image runs a bundle built with `bun build` (`dist/`), not the
source tree, so it does not need `node_modules`. These files are copied to
the old source paths in the image so commands such as
`bun run src/infra/worker.ts` keep working in existing Compose files and
Kubernetes manifests. They are not part of the API source and are not
type-checked.
