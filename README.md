# cluster-paths

Shows how someone who breaks into one app in a Kubernetes cluster could go on to take over all of it, and which single fix stops the most routes.

Tools that find these routes already exist ([KubeHound](https://github.com/DataDog/KubeHound), [IceKube](https://github.com/WithSecureLabs/IceKube)). This one is about proof: every kind of route it reports is meant to be run on a throwaway cluster, and the results published, including the ones that fail.

**Status:** just started. It reads a cluster's settings. It doesn't find routes yet.

| Step | |
|---|---|
| Read a cluster's settings, without keeping secret values | in progress |
| Work out who can do what, checked against Kubernetes' own answers | |
| First six rules and the route finder | |
| Run those routes for real | |
| Six more rules | |
| Best single fix, score on KubeHound's test cluster | |
| Page in the browser | |
| Command line for build checks | |
| Final score and first release | |

The design, its threat model and its limits are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## License

[MIT](LICENSE)
