# cluster-paths

Shows how someone who breaks into one app in a Kubernetes cluster could go on to take over all of it, and which single fix stops the most routes.

Tools that find these routes already exist ([KubeHound](https://github.com/DataDog/KubeHound), [IceKube](https://github.com/WithSecureLabs/IceKube)). This one is about proof: every kind of route it reports is meant to be run on a throwaway cluster, and the results published, including the ones that fail.

**Status:** just started. It reads a cluster's settings and works out who can do what. It doesn't find routes yet.

| Step | |
|---|---|
| Read a cluster's settings, without keeping secret values | done |
| Work out who can do what, checked against Kubernetes' own answers | done |
| First six rules and the route finder | next |
| Run those routes for real | |
| Six more rules | |
| Best single fix, score on KubeHound's test cluster | |
| Page in the browser | |
| Command line for build checks | |
| Final score and first release | |

## Reading a cluster

`scripts/export.sh` saves the settings with `kubectl`. It only reads from the cluster, and it saves secrets by name and type, without their values.

- Plain YAML manifests work too, including output from `helm template`.
- Secret values and environment variables are dropped while reading, even if a file has them. The exported file can still hold passwords from environment variables, so keep it private.
- Whatever can't be read is reported with its place in the file. A missing object could mean a missing route, so nothing is skipped quietly.
- Limits: 100 MB for JSON, 20 MB for YAML, 500,000 objects in a file.

CI starts a real Kubernetes cluster, exports it, and checks that every object the cluster lists was read.

## Who can do what

For any account, it says whether an action is allowed and which binding, role and rule allow it. It covers wildcards, subresources, rules limited to names, groups, and roles that collect other roles.

Every CI run asks a real Kubernetes cluster and this engine the same questions, and one different answer fails the build. The same questions also go to seven versions broken on purpose, and each has to be caught.

It only knows permissions that come from roles (RBAC). A cluster can also allow or refuse things through webhooks or admission policies, which aren't in the export.

## Development

Needs Node 22.18 or newer.

```sh
npm ci
npm test
npm run lint
npm run typecheck
```

The design, its threat model and its limits are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## License

[MIT](LICENSE)
