# Architecture

## Context

Kubernetes runs a company's apps, each in its own box (a pod). Every pod has an identity with permissions. If someone breaks into one app, the question is how far they get. Often a small permission, like "may create pods", leads step by step to controlling everything.

cluster-paths reads a cluster's settings and answers:
1. From each app, is there a route to the whole cluster, and what are its steps?
2. Which single change cuts the most routes?

**The numbers it publishes:**
- Of the routes it reports, how many work when they're really run?
- Of the known routes in someone else's test cluster, how many does it find?
- How many look-alikes that don't work does it wrongly report?

## What exists already (GitHub and web search, 30 Dec 2026, code not run)

| Tool | Note |
|---|---|
| [KubeHound](https://github.com/DataDog/KubeHound) (Apache-2.0, Go, about 1,000 stars) | The well-known one. Finds routes, needs a graph database and its query language |
| [IceKube](https://github.com/WithSecureLabs/IceKube) (Apache-2.0, about 190 stars) | Same idea |
| [BloodHound-Kube](https://www.ibm.com/think/x-force/bloodhound-kube) (IBM) | Sends Kubernetes data to BloodHound |
| [Kubesplaining](https://pkg.go.dev/github.com/0hardik1/kubesplaining) | Finds routes and writes an HTML report |
| Student and hackathon projects | About ten "attack path visualizer" repos with 0 to 4 stars, some with choke points |

Finding routes is **not new**. What this one adds:
- every kind of route is run on a throwaway cluster in CI, and the result is published, including the failures
- it works in a browser with nothing installed, and the settings never leave the page

## Components

```mermaid
flowchart LR
    K[kubectl export<br/>no secret values] --> P[Reader]
    Y[YAML files in a repo] --> P
    P --> G[Rules build a graph<br/>who can do what to whom]
    G --> R[Route finder<br/>and best fix]
    R --> C[Command line, SARIF]
    R --> W[React page<br/>in the browser]
    subgraph CI only
        R --> T[Proof runner] --> D[kind: a throwaway cluster]
        D --> N[Published results]
    end
```

| Part | What it does |
|---|---|
| Reader | Pods, service accounts, roles, bindings, workloads. Drops secret values if someone includes them, and says so |
| Rules | One small file per trick: what it needs, what it gives, why, how to fix it. Same-namespace and cluster-wide permissions are kept apart |
| Route finder | Shortest routes from each pod to cluster admin or the machine underneath, and the one change that cuts the most |
| Page | The route as a picture, step by step in plain words. Remove a permission and see which routes break. Loads an example first |
| Command line | Same engine. Fails a build only on new routes |
| Proof runner | Runs a route's steps as that pod, then checks it really has admin. CI only, never shipped in the tool |

One TypeScript engine is used by the page, the command line and the proof runner, so they can't disagree.

## First version's rules (about 12)

Create pods, run commands in pods, change workloads, read secrets, request tokens, impersonate, bind roles, escalate roles, privileged pod, host folders, host processes, container runtime socket. Everything else is listed as "not checked", never as safe.

## Measuring it

| Test | How |
|---|---|
| Proof | Each rule's route is run on kind. A route counts only if the pod ends up with admin or reads a marker file on the node |
| Catch rate | KubeHound's own test cluster (Apache-2.0, credited, pinned to a commit). Some files are kept aside and scored once at the end |
| False alarms | KubeHound's cases that are meant to fail, plus my own near misses, also run on kind to confirm they fail |
| Real settings | Ten popular public install files: what it reports, each checked by hand |

Tricks that would change the CI machine's own kernel aren't run. They're marked "not proven".

## Decisions

| Decision | Choice | Why |
|---|---|---|
| Stack | TypeScript, React, Vite; Node command line; Kubernetes (kind), GitHub Actions | Kubernetes and TypeScript are on the CV and barely in the portfolio |
| Input | A file, not a live connection | The tool never needs cluster access or a password |
| Reading YAML | js-yaml in YAML 1.1 mode | Kubernetes reads `yes` as true. The first library tried took 50 seconds on a 0.5 MB file with 40,000 keys |
| Kubernetes runs | Only in GitHub Actions | No Docker needed on the laptop; free for public repos |
| Demo | GitHub Pages | Free, no server |
| AI | None in the first version | The answer has to be the same every time |

## Threat model (STRIDE)

| Threat | Risk | Answer |
|---|---|---|
| Spoofing | A changed release poses as the tool | Released from CI only, with provenance |
| Tampering | A crafted file breaks the parser or the page (YAML bombs, HTML in names) | Size and alias limits; names shown as text only; strict content policy |
| Repudiation | Nobody can tell which version gave a result | Version and input hash in every report |
| Information disclosure | The export has secrets, or shows how to attack the cluster | Export command leaves out secret values; the page sends nothing |
| Denial of service | A huge cluster freezes the page | Work runs off the main thread, with a stated limit |
| Elevation of privilege | The proof runner is used on a real cluster | Not shipped; refuses any cluster it didn't create itself |

## Limits, said up front

- It reads settings only. It doesn't know about software bugs, network rules or what admission policies would block.
- Cloud permissions reached from a pod (AWS IAM) are out of the first version.
- "No route found" means none of the checked kinds, not that the cluster is safe.

## Plan

| Day | Work |
|---|---|
| 1 | Repo, this design, CI, reader with bad-input tests |
| 2 | Permission engine, checked against Kubernetes' own answers (`kubectl auth can-i`) on kind |
| 3 | First six rules and the route finder |
| 4 | Proof runner; run those six for real |
| 5 | Other six rules, proven or marked |
| 6 | Best fix; KubeHound development score |
| 7 | Page: route picture and what-if |
| 8 | Command line with SARIF; ten public install files |
| 9 | Final score once; README, demo, v0.1.0 |

Cost: nothing.
