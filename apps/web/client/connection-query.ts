import { useQuery } from "@tanstack/react-query";
import type { ConnectorKind } from "@2do/api/connectors";
import { api } from "./query.ts";

export const connectionKey = (kind: ConnectorKind) => ["planner", "connections", kind];

export function useConnection(kind: ConnectorKind) {
  return useQuery({
    queryKey: connectionKey(kind),
    queryFn: async () =>
      (await api.GET("/api/connections/{kind}", { params: { path: { kind } } })).data!,
    refetchInterval: (query) => (query.state.data?.account ? 30_000 : false),
  });
}
