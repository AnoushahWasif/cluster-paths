#!/usr/bin/env bash
# The reader leaves these out, saying Kubernetes would refuse them. Make sure it does.
set -euo pipefail

refused() {
  local name=$1 expected=$2 answer
  if answer=$(kubectl apply --dry-run=server -f - 2>&1); then
    echo "$name: accepted, but the reader leaves it out"
    exit 1
  fi
  if ! grep -q "$expected" <<<"$answer"; then
    echo "$name: refused for another reason: $answer"
    exit 1
  fi
  echo "$name: refused"
}

refused 'cluster-wide binding to an account without a namespace' 'subjects\[0\].namespace: Required' <<'YAML'
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata: { name: x }
roleRef: { apiGroup: rbac.authorization.k8s.io, kind: ClusterRole, name: shop-part }
subjects: [{ kind: ServiceAccount, name: web }]
YAML

refused 'cluster-wide binding to a namespaced role' 'roleRef.kind: Unsupported value' <<'YAML'
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata: { name: x }
roleRef: { apiGroup: rbac.authorization.k8s.io, kind: Role, name: pod-maker }
YAML

refused 'true in quotes' 'hostPID' <<'YAML'
apiVersion: v1
kind: Pod
metadata: { name: x, namespace: shop }
spec: { hostPID: "true", containers: [{ name: x, image: x }] }
YAML

refused 'pod without containers' 'spec.containers: Required' <<'YAML'
apiVersion: v1
kind: Pod
metadata: { name: x, namespace: shop }
spec: { containers: [] }
YAML
