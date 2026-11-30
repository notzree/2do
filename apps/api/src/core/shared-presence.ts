import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { z } from "zod";

const id = z.object({ client: z.uint32(), clock: z.int().nonnegative() });
const position = z.object({
  type: id.nullish(),
  tname: z.literal("default").nullish(),
  item: id.nullish(),
  assoc: z.int().optional(),
});
const presence = z
  .object({ cursor: z.object({ anchor: position, head: position }).nullish() })
  .nullable();

export function readPresence(bytes: Uint8Array, owner: boolean) {
  const reader = decoding.createDecoder(bytes);
  if (decoding.readVarUint(reader) !== 1) throw new Error("Only send your own cursor");
  const client = decoding.readVarUint(reader),
    clock = decoding.readVarUint(reader);
  const value = presence.parse(JSON.parse(decoding.readVarString(reader)));
  if (decoding.hasContent(reader) || client > 0xffffffff) throw new Error("Invalid cursor");
  const state = value && {
    ...value,
    user: { name: owner ? "Owner" : "Collaborator", color: owner ? "#3569b8" : "#9c596e" },
  };
  return { client, clock, state };
}
export type Presence = ReturnType<typeof readPresence>;
export function encodePresence({ client, clock, state }: Presence) {
  const writer = encoding.createEncoder();
  encoding.writeVarUint(writer, 1);
  encoding.writeVarUint(writer, client);
  encoding.writeVarUint(writer, clock);
  encoding.writeVarString(writer, JSON.stringify(state));
  return encoding.toUint8Array(writer);
}
