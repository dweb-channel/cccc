import type { ConnectInstance } from "./protocol";

// Only duplicate names need an identifier in the main label. The account name
// remains unchanged, including when several instances share one host.
export function instanceName(
  instance: ConnectInstance,
  peers: ConnectInstance[],
  ownInstance?: ConnectInstance,
): string {
  const name = instance.display_name.trim().toLowerCase();
  const matches = (peer: ConnectInstance) =>
    peer.instance_id !== instance.instance_id && peer.display_name.trim().toLowerCase() === name;
  const duplicate = (ownInstance && matches(ownInstance)) || peers.some(matches);
  return duplicate
    ? `${instance.display_name} · ${instance.instance_id.slice(-6)}`
    : instance.display_name;
}
