import { OfflineManager, type OfflinePackStatus } from "@maplibre/maplibre-react-native";
import * as Network from "expo-network";

const CAMBRIDGE_PACK_NAME = "wastewise-cambridge-streets-v1";
const CAMBRIDGE_BOUNDS: [GeoJSON.Position, GeoJSON.Position] = [
  [0.015, 52.155],
  [0.245, 52.27],
];

const mapTilerKey = process.env.EXPO_PUBLIC_MAPTILER_KEY;

export const cambridgeMapStyle = mapTilerKey
  ? `https://api.maptiler.com/maps/streets-v2/style.json?key=${mapTilerKey}`
  : null;

export type OfflineMapProgress = {
  status: "ready" | "downloading" | "waiting-for-wifi" | "unavailable" | "error";
  percentage: number;
  message: string;
};

/**
 * Android emulators commonly report a connected desktop network as `UNKNOWN`.
 * Treat that the same as Wi-Fi, but never start a sizeable map download on a
 * positively identified cellular connection.
 */
export function canDownloadOfflineMap(network: Network.NetworkState): boolean {
  return (
    network.isConnected !== false &&
    network.isInternetReachable !== false &&
    network.type !== Network.NetworkStateType.CELLULAR
  );
}

function fromPackStatus(status: OfflinePackStatus): OfflineMapProgress {
  const percentage = Math.max(0, Math.min(100, Math.round(status.percentage)));
  if (percentage >= 100) {
    return { status: "ready", percentage: 100, message: "Cambridge map is ready for offline use." };
  }
  return {
    status: "downloading",
    percentage,
    message: `Preparing offline Cambridge map… ${percentage}%`,
  };
}

export async function getCambridgeOfflineMapProgress(): Promise<OfflineMapProgress> {
  if (!cambridgeMapStyle) {
    return { status: "unavailable", percentage: 0, message: "Offline map is not configured in this build." };
  }

  try {
    const pack = await OfflineManager.getPack(CAMBRIDGE_PACK_NAME);
    return pack ? fromPackStatus(await pack.status()) : {
      status: "waiting-for-wifi",
      percentage: 0,
      message: "Offline Cambridge map will download automatically on Wi-Fi.",
    };
  } catch {
    return { status: "waiting-for-wifi", percentage: 0, message: "Offline Cambridge map will download automatically on Wi-Fi." };
  }
}

/** Starts or resumes one small Cambridge map pack. Call only while on Wi-Fi. */
export async function prepareCambridgeOfflineMap(
  onProgress: (progress: OfflineMapProgress) => void,
): Promise<() => void> {
  if (!cambridgeMapStyle) {
    onProgress({
      status: "unavailable",
      percentage: 0,
      message: "Offline map is not configured in this build.",
    });
    return () => {};
  }

  try {
    OfflineManager.setProgressEventThrottle(1_000);
    OfflineManager.setTileCountLimit(20_000);
    const existing = await OfflineManager.getPack(CAMBRIDGE_PACK_NAME);

    const progressListener = (_pack: unknown, status: OfflinePackStatus) => {
      onProgress(fromPackStatus(status));
    };
    const errorListener = (_pack: unknown, error: { message?: string }) => {
      onProgress({
        status: "error",
        percentage: 0,
        message: error.message || "The offline map could not be downloaded.",
      });
    };

    if (existing) {
      const status = await existing.status();
      onProgress(fromPackStatus(status));
      if (status.percentage < 100) {
        await OfflineManager.subscribe(CAMBRIDGE_PACK_NAME, progressListener, errorListener);
        await existing.resume();
      }
    } else {
      await OfflineManager.createPack(
        {
          name: CAMBRIDGE_PACK_NAME,
          styleURL: cambridgeMapStyle,
          bounds: CAMBRIDGE_BOUNDS,
          minZoom: 10,
          maxZoom: 15,
          metadata: { area: "Cambridge", version: 1 },
        },
        progressListener,
        errorListener,
      );
      onProgress({
        status: "downloading",
        percentage: 0,
        message: "Preparing offline Cambridge map…",
      });
    }
  } catch (error) {
    onProgress({
      status: "error",
      percentage: 0,
      message: error instanceof Error ? error.message : "The offline map could not be prepared.",
    });
  }

  return () => OfflineManager.unsubscribe(CAMBRIDGE_PACK_NAME);
}

export const offlineMapPackName = CAMBRIDGE_PACK_NAME;
