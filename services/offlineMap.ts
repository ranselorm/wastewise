import { OfflineManager, type OfflinePackStatus } from "@maplibre/maplibre-react-native";
import * as Network from "expo-network";

const CAMBRIDGE_PACK_VERSION = 1;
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
  if (status.state === "complete" || percentage >= 100) {
    return { status: "ready", percentage: 100, message: "Cambridge map is ready for offline use." };
  }
  return {
    status: "downloading",
    percentage,
    message: `Preparing offline Cambridge map… ${percentage}%`,
  };
}

async function getCambridgePack() {
  const packs = await OfflineManager.getPacks();
  return packs.find(
    (pack) =>
      pack.metadata.area === "Cambridge" &&
      pack.metadata.version === CAMBRIDGE_PACK_VERSION,
  );
}

export async function getCambridgeOfflineMapProgress(): Promise<OfflineMapProgress> {
  if (!cambridgeMapStyle) {
    return { status: "unavailable", percentage: 0, message: "Offline map is not configured in this build." };
  }

  try {
    const pack = await getCambridgePack();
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

  let listeningPackId: string | null = null;

  try {
    OfflineManager.setProgressEventThrottle(1_000);
    OfflineManager.setTileCountLimit(20_000);
    const existing = await getCambridgePack();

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
      if (status.state !== "complete" && status.percentage < 100) {
        await OfflineManager.addListener(existing.id, progressListener, errorListener);
        listeningPackId = existing.id;
        await existing.resume();
      }
    } else {
      const pack = await OfflineManager.createPack(
        {
          mapStyle: cambridgeMapStyle,
          bounds: CAMBRIDGE_BOUNDS,
          minZoom: 10,
          maxZoom: 15,
          metadata: { area: "Cambridge", version: CAMBRIDGE_PACK_VERSION },
        },
        progressListener,
        errorListener,
      );
      listeningPackId = pack.id;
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

  return () => {
    if (listeningPackId) OfflineManager.removeListener(listeningPackId);
  };
}

export const offlineMapPackName = "Cambridge offline map";
