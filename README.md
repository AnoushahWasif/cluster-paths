# cluster-paths

Shows how someone who breaks into one app in a Kubernetes cluster could go on to take over all of it, and which single fix stops the most routes.

Tools that find these routes already exist ([KubeHound](https://github.com/DataDog/KubeHound), [IceKube](https://github.com/WithSecureLabs/IceKube)). This one is about proof: every kind of route it reports is run on a throwaway cluster, and the results published, including the ones that fail.

**Status:** early. It finds routes with six kinds of tricks and runs each one for real on a throwaway cluster, where all six reach cluster-admin.

| Step | |
|---|---|
| Read a cluster's settings, without keeping secret values | done |
| Work out who can do what, checked against Kubernetes' own answers | done |
| First six rules and the route finder | done |
| Run those routes for real | done |
| Six more rules | next |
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

## Finding routes

From every running app, it looks for the shortest route to the whole cluster, and to a machine the cluster runs on. For example:

```text
Deployment market/creator to the cluster:
  - Use the token in the pod, of service account market/creator
  - Create a pod in vault
  - Have it run as service account vault/root
  - This may do anything in the cluster
```

The six tricks so far: create pods, run commands in pods, change workloads, read secrets, request tokens, and act as someone else. Each step lists the exact requests it takes and the permission that allows them. If a step depends on something the files don't show, such as a random pod name or an old Kubernetes version, it says so.

In CI, six planted apps must each give the route they were made for, five look-alikes must give none, and the cluster must allow every request in every route.

Every route is then run end to end on a throwaway cluster. Starting from each app's own token, the runner carries out the real steps and ends by creating a binding to cluster-admin, which Kubernetes refuses to anyone who isn't already admin. All six reach it. The runner executes real privilege escalation, so it creates its own cluster and refuses to touch any other.

**Not checked yet:** privileged pods, host folders, host processes, the container runtime socket, binding and escalating roles (all planned), debug containers, attaching to a running process, and network or admission policies. No route found means none of the checked kinds, not that the cluster is safe.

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
