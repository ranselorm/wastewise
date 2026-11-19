import Feather from "@expo/vector-icons/Feather";
import { Camera, Map, Marker } from "@maplibre/maplibre-react-native";
import { Component, type ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import { cambridgeMapStyle } from "../services/offlineMap";
import type { Coordinates, RecyclingCentre } from "../services/offlineRecyclingCentres";

type OfflineStreetMapProps = {
  centres: RecyclingCentre[];
  selectedCentreId?: string;
  userLocation: Coordinates | null;
  onSelectCentre: (centre: RecyclingCentre) => void;
  onMapError: () => void;
};

class OfflineMapErrorBoundary extends Component<
  { children: ReactNode; onMapError: () => void },
  { hasError: boolean }
> {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch() {
    this.props.onMapError();
  }

  render() {
    return this.state.hasError ? null : this.props.children;
  }
}

/** Real MapLibre street map backed by the downloaded Cambridge offline pack. */
export default function OfflineStreetMap({
  centres,
  selectedCentreId,
  userLocation,
  onSelectCentre,
  onMapError,
}: OfflineStreetMapProps) {
  if (!cambridgeMapStyle) return null;

  return (
    <View style={styles.wrapper}>
      <OfflineMapErrorBoundary onMapError={onMapError}>
        <Map mapStyle={cambridgeMapStyle} style={styles.map}>
          <Camera initialViewState={{ center: [0.1218, 52.2053], zoom: 10.8 }} />
          {centres.map((centre) => {
            const selected = centre.id === selectedCentreId;
            return (
              <Marker
                lngLat={[centre.longitude, centre.latitude]}
                id={centre.id}
                key={centre.id}
                onPress={() => onSelectCentre(centre)}
              >
                <View style={[styles.pin, selected && styles.selectedPin]}>
                  <Feather name="map-pin" color="#FFFFFF" size={16} />
                </View>
              </Marker>
            );
          })}
          {userLocation ? (
            <Marker lngLat={[userLocation.longitude, userLocation.latitude]} id="saved-user-location">
              <View style={styles.userPin}>
                <Feather name="navigation" color="#FFFFFF" size={14} />
              </View>
            </Marker>
          ) : null}
        </Map>
      </OfflineMapErrorBoundary>
      <View pointerEvents="none" style={styles.badge}>
        <Feather name="download" color="#244A3C" size={14} />
        <Text style={styles.badgeText}>Offline Cambridge map</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: { height: 270, position: "relative", width: "100%" },
  map: { height: 270, width: "100%" },
  pin: {
    alignItems: "center",
    backgroundColor: "#244A3C",
    borderColor: "#FFFFFF",
    borderRadius: 18,
    borderWidth: 3,
    height: 36,
    justifyContent: "center",
    width: 36,
  },
  selectedPin: { backgroundColor: "#146CBB", height: 42, width: 42, borderRadius: 21 },
  userPin: {
    alignItems: "center",
    backgroundColor: "#B86635",
    borderColor: "#FFFFFF",
    borderRadius: 15,
    borderWidth: 3,
    height: 30,
    justifyContent: "center",
    width: 30,
  },
  badge: {
    alignItems: "center",
    backgroundColor: "rgba(248, 247, 239, 0.94)",
    borderColor: "#C8DBC9",
    borderRadius: 14,
    borderWidth: 1,
    flexDirection: "row",
    left: 12,
    paddingHorizontal: 10,
    paddingVertical: 7,
    position: "absolute",
    top: 12,
  },
  badgeText: { color: "#244A3C", fontSize: 12, fontWeight: "800", marginLeft: 6 },
});
