#!/usr/bin/env bash
# Saves the settings cluster-paths reads. It only reads from the cluster.
# Secrets are saved by name and type, without their values. Pod settings can still hold
# passwords in environment variables, so treat the folder as private.
set -euo pipefail

out=${1:-export}
here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$out"

kubectl get --all-namespaces -o json \
  serviceaccounts,roles.rbac.authorization.k8s.io,clusterroles.rbac.authorization.k8s.io,rolebindings.rbac.authorization.k8s.io,clusterrolebindings.rbac.authorization.k8s.io,pods,replicationcontrollers,deployments.apps,replicasets.apps,statefulsets.apps,daemonsets.apps,jobs.batch,cronjobs.batch \
  > "$out/cluster.json"
kubectl get secrets --all-namespaces -o go-template-file="$here/secret-names.tmpl" > "$out/secrets.yaml"
echo "Saved to $out"
