import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";

export function useDevices() {
  return useQuery({
    queryKey: ["devices"],
    queryFn: api.devices,
    refetchInterval: 60_000,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
  });
}
