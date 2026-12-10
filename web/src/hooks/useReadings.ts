import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";

export function useReadings(
  deviceId: string | undefined,
  from: number,
  to: number,
  bucket: "auto" | 0 | number = "auto",
  maxPoints = 600,
) {
  return useQuery({
    queryKey: ["readings", deviceId, from, to, bucket, maxPoints],
    queryFn: () =>
      api.readings({
        device_id: deviceId as string,
        from,
        to,
        bucket,
        max_points: maxPoints,
      }),
    enabled: Boolean(deviceId),
    refetchInterval: 60_000,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    // Keep the previous series visible while a new device/range loads.
    placeholderData: (previous) => previous,
  });
}
