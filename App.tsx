import "./global.css";

import Feather from "@expo/vector-icons/Feather";
import { CameraView, type CameraType, useCameraPermissions } from "expo-camera";
import { StatusBar } from "expo-status-bar";
import * as Network from "expo-network";
import { useEffect, useRef, useState } from "react";
import {
  Alert,
  Animated,
  Easing,
  Image,
  Pressable,
  ScrollView,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import Header from "./components/Header";
import BinCollection from "./components/BinCollection";
import AppText from "./components/AppText";
import LanguageSelector from "./components/LanguageSelector";
import RecyclingFinder from "./components/RecyclingFinder";
import ScanHistory from "./components/ScanHistory";
import * as ImagePicker from "expo-image-picker";

import {
  classifyImage,
  type WasteCategory,
} from "./services/wastewiseClassifier.ts";
import {
  guidanceForClassification,
  RETAKE_MESSAGE,
  type DisposalGuidance,
} from "./services/disposalPolicy";
import { explainVerifiedFacts } from "./services/wastewiseLlama";
import { saveScan } from "./services/scanHistory";
import {
  availableLanguages,
  languageName,
  loadSelectedLanguage,
  saveSelectedLanguage,
  translateEnglish,
  type LanguageOption,
} from "./services/translation";
import {
  repeatSpeech,
  setVoiceGuidanceEnabled,
  speak,
  stopSpeech,
} from "./services/speechService";
import { AppLanguageProvider } from "./services/appLanguage";
import { prepareCambridgeOfflineMap } from "./services/offlineMap";

type Screen =
  | "home"
  | "guide"
  | "camera"
  | "choose"
  | "preview"
  | "analysing"
  | "result"
  | "finder"
  | "history"
  | "binCollection";
type ImageSource = "camera" | "gallery" | null;

type Item = {
  name: string;
  category: string;
  action: string;
};
const MIN_ANALYSIS_TIME_MS = 1_500;

function guidanceSteps(
  generated: string | null,
  verifiedFacts: readonly string[],
): readonly string[] {
  if (!generated) return verifiedFacts;

  // Llama is allowed to make the wording warmer, but the app keeps the
  // approved facts if it does not return one clear line for every fact.
  const steps = generated
    .split(/(?:^|\n)\s*\d+[.)]\s*/)
    .map((step) => step.trim())
    .filter(Boolean);

  return steps.length === verifiedFacts.length ? steps : verifiedFacts;
}

const processingMessages = [
  "Getting your photo ready",
  "Looking for useful details",
  "Matching it with waste types",
] as const;

const exampleItems: Item[] = [
  {
    name: "Plastic bottle",
    category: "Plastic recycling",
    action: "Empty it, give it a quick rinse, then place it in recycling.",
  },
  {
    name: "Aluminium can",
    category: "Metal recycling",
    action: "Empty it and place it in recycling.",
  },
  {
    name: "Battery",
    category: "Battery collection",
    action:
      "Do not put it in household recycling. Take it to a battery collection point.",
  },
];

export default function App() {
  const [screen, setScreen] = useState<Screen>("home");
  const [screenBeforeGuide, setScreenBeforeGuide] =
    useState<Exclude<Screen, "guide">>("home");
  const [item, setItem] = useState<Item>(exampleItems[0]);

  // A local URI returned by the device camera after a user takes a photo.
  const [photoUri, setPhotoUri] = useState<string | null>(null);
  // The preview uses this to offer the right replacement action.
  const [imageSource, setImageSource] = useState<ImageSource>(null);
  const [facing, setFacing] = useState<CameraType>("back");
  const [permission, requestPermission] = useCameraPermissions();
  const cameraRef = useRef<CameraView>(null);
  const [confidence, setConfidence] = useState<number | null>(null);
  const [guidance, setGuidance] = useState<DisposalGuidance | null>(null);
  const [friendlyGuidance, setFriendlyGuidance] = useState<string | null>(null);
  const [processingStep, setProcessingStep] = useState(0);
  const [hasSavedCurrentResult, setHasSavedCurrentResult] = useState(false);
  const [voiceGuidanceEnabled, setVoiceGuidanceEnabledState] = useState(false);
  const [selectedLanguage, setSelectedLanguage] = useState("en");
  const [availableLanguageOptions, setAvailableLanguageOptions] = useState<LanguageOption[]>([
    { code: "en", name: "English" },
  ]);
  const [languagePickerVisible, setLanguagePickerVisible] = useState(false);
  const [translatedSteps, setTranslatedSteps] = useState<string[] | null>(null);
  const [isTranslating, setIsTranslating] = useState(false);
  const [translationError, setTranslationError] = useState<string | null>(null);
  const processingPulse = useRef(new Animated.Value(0)).current;
  const analysisRequestId = useRef(0);

  // This is intentionally quiet: the Cambridge pack starts automatically once
  // the app sees Wi-Fi, so people do not need to remember a download step.
  useEffect(() => {
    let active = true;
    let started = false;
    let stopListening: (() => void) | undefined;

    const beginWhenOnWifi = async (network: Network.NetworkState) => {
      if (
        started ||
        network.type !== Network.NetworkStateType.WIFI ||
        network.isInternetReachable === false
      ) {
        return;
      }
      started = true;
      stopListening = await prepareCambridgeOfflineMap(() => {});
    };

    void Network.getNetworkStateAsync().then(beginWhenOnWifi).catch(() => {});
    const subscription = Network.addNetworkStateListener((network) => {
      if (active) void beginWhenOnWifi(network);
    });

    return () => {
      active = false;
      subscription.remove();
      stopListening?.();
    };
  }, []);

  useEffect(() => {
    if (screen !== "analysing") return;

    setProcessingStep(0);

    const messageTimer = setInterval(() => {
      setProcessingStep((current) =>
        current === processingMessages.length - 1 ? 0 : current + 1,
      );
    }, 700);

    const pulse = Animated.loop(
      Animated.sequence([
        Animated.timing(processingPulse, {
          toValue: 1,
          duration: 700,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(processingPulse, {
          toValue: 0,
          duration: 700,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ]),
    );

    pulse.start();

    return () => {
      clearInterval(messageTimer);
      pulse.stop();
      processingPulse.setValue(0);
    };
  }, [processingPulse, screen]);

  useEffect(() => {
    let active = true;
    const loadLanguagePreferences = async () => {
      try {
        const [savedLanguage, supportedLanguages] = await Promise.all([
          loadSelectedLanguage(),
          availableLanguages(),
        ]);
        if (!active) return;
        setAvailableLanguageOptions(supportedLanguages);
        if (supportedLanguages.some((language) => language.code === savedLanguage)) {
          setSelectedLanguage(savedLanguage);
        } else {
          setSelectedLanguage("en");
        }
      } catch {
        // English remains available even if the optional native translator fails.
      }
    };
    void loadLanguagePreferences();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (screen !== "analysing") return;

    // Demo results do not have a real photo, so keep their short delay.
    if (!photoUri) {
      const timer = setTimeout(() => setScreen("result"), MIN_ANALYSIS_TIME_MS);
      return () => clearTimeout(timer);
    }

    let stillOnThisScreen = true;
    const requestId = ++analysisRequestId.current;
    const analysisStartedAt = Date.now();

    const analysePhoto = async () => {
      try {
        // Calls the Android Kotlin module, which runs ExecuTorch locally.
        const classification = await classifyImage(photoUri);

        // On-device inference can be very fast. Keep the friendly processing
        // state visible long enough for the user to understand what happened.
        const elapsedTime = Date.now() - analysisStartedAt;
        const remainingTime = Math.max(0, MIN_ANALYSIS_TIME_MS - elapsedTime);

        if (remainingTime > 0) {
          await new Promise<void>((resolve) => {
            setTimeout(resolve, remainingTime);
          });
        }

        if (!stillOnThisScreen) return;

        const selectedGuidance = guidanceForClassification(
          classification.category,
          classification.confidence,
          classification.runnerUpConfidence,
        );

        if (!stillOnThisScreen) return;
        setGuidance(selectedGuidance);
        setFriendlyGuidance(null);
        setItem({
          name: selectedGuidance?.title ?? classification.category,
          category: selectedGuidance?.title ?? "We are not sure",
          action: selectedGuidance?.facts.join("\n") ?? "",
        });
        setConfidence(classification.confidence);
        setScreen("result");

        // The classifier result is ready now, so show it immediately. Llama
        // is only an optional wording layer and must never hold up the result
        // screen, especially on a slower emulator or phone.
        if (selectedGuidance) {
          void explainVerifiedFacts(selectedGuidance.facts)
            .then((wording) => {
              if (analysisRequestId.current === requestId) {
                setFriendlyGuidance(wording);
              }
            })
            .catch((error) => {
              // The verified facts are already visible as the safe fallback.
              console.warn("Llama wording unavailable:", error);
            });
        }
      } catch (error) {
        console.error("Classification failed:", error);

        const details = error instanceof Error ? error.message : String(error);

        Alert.alert("Could not analyse this photo", details);

        setScreen("preview");
      }
    };

    void analysePhoto();

    return () => {
      stillOnThisScreen = false;
    };
  }, [screen, photoUri]);

  const openCamera = async () => {
    // Ask only when someone chooses to scan, rather than on app launch.
    if (!permission?.granted) {
      const result = await requestPermission();
      if (!result.granted) return;
    }

    setPhotoUri(null);
    setImageSource(null);
    setScreen("camera");
  };

  const capturePhoto = async () => {
    const photo = await cameraRef.current?.takePictureAsync({ quality: 0.7 });
    if (!photo) return;

    setPhotoUri(photo.uri);
    setImageSource("camera");
    setItem(exampleItems[0]);
    setConfidence(null);
    setGuidance(null);
    setFriendlyGuidance(null);
    setHasSavedCurrentResult(false);
    setScreen("preview");
  };

  // function to pick image from gallery
  const pickFromGallery = async () => {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();

    if (!permission.granted) {
      // Later: show a friendly message explaining why access is needed.
      console.log(
        "Permission denied. Please allow permission to access gallery.",
      );

      return;
    }

    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      allowsEditing: false,
      quality: 0.7,
    });

    if (result.canceled) {
      console.log("No image selected. Please select an image to analyze.");

      return;
    }

    console.log(result.assets[0].uri, "Selected image object");
    setPhotoUri(result.assets[0].uri);
    setImageSource("gallery");
    setItem(exampleItems[0]);
    setConfidence(null);
    setGuidance(null);
    setFriendlyGuidance(null);
    setHasSavedCurrentResult(false);
    setScreen("preview");
  };

  const chooseDemoItem = (nextItem: Item) => {
    setPhotoUri(null);
    setItem(nextItem);
    setGuidance(null);
    setFriendlyGuidance(null);
    setHasSavedCurrentResult(false);
    setScreen("analysing");
  };

  const openGuide = () => {
    if (screen === "guide") return;

    setScreenBeforeGuide(screen);
    setScreen("guide");
  };

  const cancelAnalysis = () => {
    // Native inference cannot safely be interrupted halfway through, but this
    // invalidates its result immediately and returns the user to the preview.
    // A later resolution from the cancelled request is therefore ignored.
    analysisRequestId.current += 1;
    setScreen("preview");
  };

  // Guidance is present only when the category-specific confidence gate has
  // accepted the result. This lets the lower, cautious e-waste threshold work
  // consistently in both the result text and the actions shown to the user.
  const isLowConfidence = confidence !== null && guidance === null;
  const resultSteps = guidance
    ? guidanceSteps(friendlyGuidance, guidance.facts)
    : item.action
        .split("\n")
        .map((step) => step.trim())
        .filter(Boolean);
  const englishGuidanceText = resultSteps.join("\n");
  const displaySteps = translatedSteps ?? resultSteps;
  const hasGuidance = guidance !== null;

  useEffect(() => {
    let active = true;

    if (screen !== "result" || !hasGuidance || selectedLanguage === "en") {
      setTranslatedSteps(null);
      setIsTranslating(false);
      setTranslationError(null);
      return () => {
        active = false;
      };
    }

    const translateGuidance = async () => {
      setIsTranslating(true);
      setTranslationError(null);
      setTranslatedSteps(null);
      try {
        const translated = [] as string[];
        for (const step of resultSteps) {
          translated.push(await translateEnglish(step, selectedLanguage));
        }
        if (active) setTranslatedSteps(translated);
      } catch {
        if (active) {
          setTranslationError("Translation could not load. Showing English guidance.");
        }
      } finally {
        if (active) setIsTranslating(false);
      }
    };

    void translateGuidance();
    return () => {
      active = false;
    };
  }, [englishGuidanceText, hasGuidance, screen, selectedLanguage]);
  const spokenResult = isLowConfidence
    ? `Let's try that again. ${RETAKE_MESSAGE}`
    : `${item.category}. ${resultSteps.join(". ")}`;
  const screenVoicePrompt =
    screen === "home"
      ? "Voice guidance is on. Welcome to Wastewise. You can scan an item, choose a photo from your gallery, view your scan history, or open the local guide."
      : screen === "guide"
        ? "Local guide. Read the recycling tips, or use the back button to return."
        : screen === "camera"
          ? "Camera. Place one item clearly in the frame, then use the take photo button."
          : screen === "choose"
            ? "Choose a sample item to see how Wastewise gives disposal guidance."
            : screen === "preview"
              ? "Photo preview. Confirm that the item is clear, then analyse the photo."
              : screen === "analysing"
                ? "Wastewise is analysing your photo on this device."
                : screen === "result"
                  ? spokenResult
                  : screen === "finder"
                    ? "Recycling centre finder. Browse the map or select a recycling centre from the list."
                    : screen === "binCollection"
                      ? "Bin collection calendar. Enter your postcode, choose your address, and load the upcoming collections."
                      : "Scan history. Review or remove your previous scan results.";

  const toggleVoiceGuidance = () => {
    const nextEnabled = !voiceGuidanceEnabled;
    setVoiceGuidanceEnabledState(nextEnabled);
    setVoiceGuidanceEnabled(nextEnabled);
  };

  // Voice guidance is opt-in. Once enabled from the home screen or header,
  // it reads the purpose of each screen as the user moves through the app.
  useEffect(() => {
    if (!voiceGuidanceEnabled) return;
    speak(screenVoicePrompt, { force: true });
  }, [screen, screenVoicePrompt, voiceGuidanceEnabled]);

  useEffect(() => {
    if (screen !== "result" || isLowConfidence || hasSavedCurrentResult) {
      return;
    }

    const saveCompletedScan = async () => {
      try {
        await saveScan({
          category: item.category,
          confidence,
          disposalGuidance: resultSteps.join("\n"),
          imageUri: photoUri,
        });

        setHasSavedCurrentResult(true);
      } catch (error) {
        console.error("Could not save scan history:", error);
      }
    };

    void saveCompletedScan();
  }, [
    confidence,
    hasSavedCurrentResult,
    isLowConfidence,
    item.category,
    photoUri,
    resultSteps,
    screen,
  ]);

  return (
    <SafeAreaView className="flex-1 bg-canvas px-6" edges={["top", "bottom"]}>
      <AppLanguageProvider language={selectedLanguage}>
        <StatusBar style="dark" />
        <Header
        onOpenGuide={openGuide}
        onOpenLanguage={() => setLanguagePickerVisible(true)}
        voiceGuidanceEnabled={voiceGuidanceEnabled}
        onToggleVoiceGuidance={toggleVoiceGuidance}
        />
      <LanguageSelector
        visible={languagePickerVisible}
        selectedLanguage={selectedLanguage}
        languages={availableLanguageOptions}
        onClose={() => setLanguagePickerVisible(false)}
        onSelect={(language) => {
          setSelectedLanguage(language);
          setLanguagePickerVisible(false);
          void saveSelectedLanguage(language);
        }}
      />

      {screen === "finder" && (
        <RecyclingFinder onClose={() => setScreen("result")} />
      )}
      {screen === "history" && (
        <ScanHistory onClose={() => setScreen("home")} />
      )}
      {screen === "binCollection" && (
        <BinCollection onClose={() => setScreen("home")} />
      )}

      {screen === "home" && (
        <View className="flex-1">
          <View className="pt-[68px]">
            <View className="flex-row items-center gap-2">
              <View className="h-2 w-2 rounded-full bg-peach" />
              <AppText className="text-[11px] font-extrabold tracking-[1.4px] text-forest-muted">
                SORT SMARTER
              </AppText>
            </View>
            <AppText className="mt-5 text-[43px] font-extrabold leading-[48px] tracking-[-1.8px] text-ink">Not sure where it belongs?</AppText>
            <AppText className="mt-[18px] max-w-[330px] text-base leading-6 text-copy">Scan everyday waste and get clear, practical guidance before it reaches the bin.</AppText>

            {/* scan an item from camera */}
            <Pressable
              onPress={openCamera}
              className="mt-[31px] flex-row items-center justify-center rounded-[18px] bg-ink py-[17px] active:opacity-85"
            >
              <Feather name="camera" size={20} color="#B7D9A8" />
              <AppText className="text-base font-extrabold text-white">  Scan an item</AppText>
            </Pressable>

            <Pressable
              onPress={pickFromGallery}
              className="mt-3 flex-row items-center justify-center rounded-[18px] border border-[#C9D5CA] bg-white py-[17px] active:bg-sage"
            >
              <Feather name="image" size={20} color="#244A3C" />
              <AppText className="text-base font-extrabold text-forest">  Choose from gallery</AppText>
            </Pressable>
            <Pressable
              onPress={() => setScreen("history")}
              className="mt-3 flex-row items-center justify-center rounded-[18px] border border-[#C9D5CA] bg-white py-[15px] active:bg-sage"
            >
              <Feather name="clock" size={19} color="#244A3C" />
              <AppText className="text-base font-extrabold text-forest">  View scan history</AppText>
            </Pressable>
            <Pressable
              onPress={() => setScreen("binCollection")}
              accessibilityRole="button"
              accessibilityLabel="Check bin collection dates"
              className="mt-3 flex-row items-center justify-center rounded-[18px] border border-[#C9D5CA] bg-white py-[15px] active:bg-sage"
            >
              <Feather name="calendar" size={19} color="#244A3C" />
              <AppText className="text-base font-extrabold text-forest">  Bin collection dates</AppText>
            </Pressable>
          </View>

          <View className="mt-9 rounded-[22px] bg-card p-[22px]">
            <View className="flex-row items-center justify-between">
              <AppText className="text-[10px] font-extrabold tracking-[1.3px] text-card-label">
                TODAY'S TIP
              </AppText>
              <Feather name="arrow-up-right" size={20} color="#244A3C" />
            </View>
            <AppText className="mt-[18px] text-[21px] font-extrabold tracking-tight text-card-ink">
              Keep recycling clean.
            </AppText>
            <AppText className="mt-2 text-sm leading-5 text-card-copy">Give food containers a quick rinse so they can be recycled properly.</AppText>
          </View>
          <AppText className="mt-auto pb-[18px] text-center text-xs font-semibold text-footer">
            On-device guidance. Thoughtful choices.
          </AppText>
        </View>
      )}

      {screen === "guide" && (
        <View className="flex-1 pt-8">
          <View className="flex-row items-center justify-between">
            <View>
              <Text className="text-[11px] font-extrabold tracking-[1.4px] text-forest-muted">
                LOCAL GUIDE
              </Text>
              <Text className="mt-3 text-[34px] font-extrabold leading-[39px] tracking-[-1.3px] text-ink">
                Sort with confidence
              </Text>
            </View>
            <View className="h-12 w-12 items-center justify-center rounded-2xl bg-sage">
              <Feather name="map-pin" size={23} color="#244A3C" />
            </View>
          </View>

          <Text className="mt-4 text-base leading-6 text-copy">
            Start with these simple habits. Waste rules can differ by area, so
            Wastewise will add local collection details later.
          </Text>

          <View className="mt-8 gap-3">
            <View className="flex-row rounded-[20px] bg-white p-5">
              <View className="h-10 w-10 items-center justify-center rounded-[14px] bg-sage">
                <Feather name="droplet" size={19} color="#244A3C" />
              </View>
              <View className="ml-4 flex-1">
                <Text className="text-base font-extrabold text-ink">
                  Keep items clean
                </Text>
                <Text className="mt-1 text-sm leading-5 text-copy">
                  Empty containers and give them a quick rinse when possible.
                </Text>
              </View>
            </View>

            <View className="flex-row rounded-[20px] bg-white p-5">
              <View className="h-10 w-10 items-center justify-center rounded-[14px] bg-[#FFF0E6]">
                <Feather name="alert-circle" size={19} color="#B86635" />
              </View>
              <View className="ml-4 flex-1">
                <Text className="text-base font-extrabold text-ink">
                  Keep batteries separate
                </Text>
                <Text className="mt-1 text-sm leading-5 text-copy">
                  Never put batteries in ordinary recycling. Take them to a
                  collection point.
                </Text>
              </View>
            </View>

            <View className="flex-row rounded-[20px] bg-white p-5">
              <View className="h-10 w-10 items-center justify-center rounded-[14px] bg-card">
                <Feather name="search" size={19} color="#244A3C" />
              </View>
              <View className="ml-4 flex-1">
                <Text className="text-base font-extrabold text-ink">
                  When in doubt, scan it
                </Text>
                <Text className="mt-1 text-sm leading-5 text-copy">
                  Take a clear photo and Wastewise will suggest the next step.
                </Text>
              </View>
            </View>
          </View>

          <Pressable
            onPress={() => setScreen(screenBeforeGuide)}
            className="mt-auto mb-5 flex-row items-center justify-center rounded-[18px] bg-ink py-[17px] active:opacity-85"
          >
            <Feather name="arrow-left" size={20} color="#B7D9A8" />
            <Text className="text-base font-extrabold text-white">
              {"  Back"}
            </Text>
          </Pressable>
        </View>
      )}

      {screen === "camera" && (
        <View className="flex-1 pt-5">
          <View className="flex-row items-center justify-between pb-4">
            <Text className="text-[11px] font-extrabold tracking-[1.4px] text-forest-muted">
              SCAN AN ITEM
            </Text>
            <Pressable
              onPress={() =>
                setFacing((current) => (current === "back" ? "front" : "back"))
              }
              className="flex-row items-center gap-2 py-1"
            >
              <Feather name="refresh-cw" size={16} color="#244A3C" />
              <Text className="text-sm font-bold text-forest">Flip camera</Text>
            </Pressable>
          </View>

          <View className="flex-1 overflow-hidden rounded-[28px] bg-ink">
            {/* The real device camera preview. */}
            <CameraView ref={cameraRef} facing={facing} style={{ flex: 1 }} />
            <View className="absolute inset-x-6 top-6 rounded-2xl bg-black/40 px-4 py-3">
              <Text className="text-center text-sm font-semibold text-white">
                Place one item clearly in the frame
              </Text>
            </View>
          </View>

          <View className="items-center py-5">
            <Pressable
              onPress={capturePhoto}
              className="h-[72px] w-[72px] items-center justify-center rounded-full border-4 border-forest bg-white active:opacity-70"
            >
              <View className="h-[56px] w-[56px] items-center justify-center rounded-full bg-forest">
                <Feather name="camera" size={23} color="#F7F7F2" />
              </View>
            </Pressable>
            <Text className="mt-2 text-sm font-bold text-forest">
              Take photo
            </Text>
          </View>

          <View className="mb-4 flex-row justify-between px-2">
            <Pressable onPress={() => setScreen("choose")}>
              <View className="flex-row items-center gap-2">
                <Feather name="list" size={16} color="#244A3C" />
                <Text className="text-sm font-bold text-forest">
                  Use demo item
                </Text>
              </View>
            </Pressable>
            <Pressable
              onPress={() => setScreen("home")}
              className="flex-row items-center gap-2"
            >
              <Feather name="x" size={16} color="#5D6C63" />
              <Text className="text-sm font-bold text-copy">Cancel</Text>
            </Pressable>
          </View>
        </View>
      )}

      {screen === "preview" && photoUri && (
        <View className="flex-1 pt-8">
          <Text className="text-[11px] font-extrabold tracking-[1.4px] text-forest-muted">
            PHOTO PREVIEW
          </Text>
          <Text className="mt-4 text-[34px] font-extrabold leading-[39px] tracking-[-1.3px] text-ink">
            Is this the right item?
          </Text>
          <Text className="mt-3 text-base leading-6 text-copy">
            Check that the item is clear and fills most of the frame before we
            analyse it.
          </Text>

          <Image
            source={{ uri: photoUri }}
            className="mt-8 h-[360px] w-full rounded-[28px] bg-sage"
            resizeMode="cover"
          />

          <Pressable
            onPress={() => setScreen("analysing")}
            className="mt-6 flex-row items-center justify-center rounded-[18px] bg-ink py-[17px] active:opacity-85"
          >
            <Feather name="arrow-right" size={20} color="#FFFFFF" />
            <Text className="text-base font-extrabold text-white">
              {"  Analyse this photo"}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => {
              if (imageSource === "camera") {
                void openCamera();
                return;
              }

              void pickFromGallery();
            }}
            className="mt-3 flex-row items-center justify-center rounded-[18px] bg-sage py-[17px] active:opacity-85"
          >
            <Feather
              name={imageSource === "camera" ? "rotate-ccw" : "image"}
              size={19}
              color="#244A3C"
            />
            <Text className="text-base font-extrabold text-forest">
              {imageSource === "camera"
                ? "  Retake photo"
                : "  Choose another photo"}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => {
              setPhotoUri(null);
              setImageSource(null);
              setScreen("home");
            }}
            className="mt-4 flex-row items-center justify-center gap-2 py-2"
          >
            <Feather name="x" size={16} color="#5D6C63" />
            <Text className="text-sm font-bold text-copy">Cancel</Text>
          </Pressable>
        </View>
      )}

      {screen === "choose" && (
        <View className="flex-1 pt-12">
          <Text className="text-[11px] font-extrabold tracking-[1.4px] text-forest-muted">
            DEMO RESULTS
          </Text>
          <Text className="mt-4 text-[34px] font-extrabold leading-[39px] tracking-[-1.3px] text-ink">
            Choose a sample{`\n`}result
          </Text>
          <Text className="mt-3 text-base leading-6 text-copy">
            Use these while the image model is still being connected.
          </Text>
          <View className="mt-8 gap-3">
            {exampleItems.map((example) => (
              <Pressable
                key={example.name}
                onPress={() => chooseDemoItem(example)}
                className="flex-row items-center rounded-[18px] border border-[#DFE4DE] bg-white p-5 active:bg-sage"
              >
                <View>
                  <Text className="text-base font-extrabold text-ink">
                    {example.name}
                  </Text>
                  <Text className="mt-1 text-sm text-copy">
                    Show sample recycling guidance
                  </Text>
                </View>
                <Feather
                  name="chevron-right"
                  size={21}
                  color="#244A3C"
                  style={{ marginLeft: "auto" }}
                />
              </Pressable>
            ))}
          </View>
          <Pressable
            onPress={openCamera}
            className="mt-auto mb-5 items-center py-4"
          >
            <Text className="text-sm font-bold text-forest">
              Back to camera
            </Text>
          </Pressable>
        </View>
      )}

      {screen === "analysing" && (
        <View className="flex-1 items-center justify-center pb-20">
          {photoUri ? (
            <Image
              source={{ uri: photoUri }}
              className="h-44 w-44 rounded-[30px]"
            />
          ) : (
            <View className="h-24 w-24 items-center justify-center rounded-full bg-sage">
              <Feather name="search" size={38} color="#244A3C" />
            </View>
          )}

          <Animated.View
            className="mt-7 h-16 w-16 items-center justify-center rounded-full bg-sage"
            style={{
              opacity: processingPulse.interpolate({
                inputRange: [0, 1],
                outputRange: [0.65, 1],
              }),
              transform: [
                {
                  scale: processingPulse.interpolate({
                    inputRange: [0, 1],
                    outputRange: [0.92, 1.08],
                  }),
                },
              ],
            }}
          >
            <Text className="text-[30px]">🌿</Text>
          </Animated.View>

          <Text className="mt-6 text-[11px] font-extrabold tracking-[1.4px] text-forest-muted">
            ON-DEVICE ANALYSIS
          </Text>
          <Text className="mt-3 text-[28px] font-extrabold tracking-tight text-ink">
            Hang tight
          </Text>
          <Text className="mt-3 max-w-[270px] text-center text-base leading-6 text-copy">
            {processingMessages[processingStep]}
          </Text>
          <Text className="mt-2 max-w-[270px] text-center text-sm leading-5 text-footer">
            Your photo stays on this phone.
          </Text>

          <View className="mt-9 flex-row gap-2">
            {processingMessages.map((message, index) => (
              <View
                key={message}
                className={`h-2 rounded-full ${
                  index === processingStep
                    ? "w-10 bg-forest"
                    : "w-2 bg-[#DDE5DC]"
                }`}
              />
            ))}
          </View>
          <Pressable
            onPress={cancelAnalysis}
            accessibilityRole="button"
            accessibilityLabel="Cancel analysis and return to photo preview"
            className="mt-9 rounded-[18px] border border-[#C9D5CA] bg-white px-7 py-4 active:bg-sage"
          >
            <Text className="text-base font-extrabold text-forest">
              Cancel and try another photo
            </Text>
          </Pressable>
        </View>
      )}

      {screen === "result" && (
        <ScrollView
          className="flex-1"
          contentContainerStyle={{ paddingTop: 32, paddingBottom: 28 }}
          showsVerticalScrollIndicator={false}
        >
          <View className="flex-row items-center justify-between">
            <View className="self-start rounded-full bg-sage px-3 py-2">
              <View className="flex-row items-center gap-1.5">
                <Feather name="check-circle" size={14} color="#244A3C" />
                <Text className="text-[11px] font-extrabold tracking-[.8px] text-forest">
                  RESULT READY
                </Text>
              </View>
            </View>
            {!isLowConfidence && confidence !== null && (
              <View className="rounded-full border border-[#D5E3D5] bg-white px-3 py-2">
                <Text className="text-[11px] font-extrabold text-forest">
                  {Math.round(confidence * 100)}% match
                </Text>
              </View>
            )}
          </View>

          {photoUri && (
            <Image
              source={{ uri: photoUri }}
              className="mt-5 h-52 w-full rounded-[26px] bg-sage"
              resizeMode="cover"
            />
          )}

          <Text className="mt-5 text-[34px] font-extrabold leading-[39px] tracking-[-1.3px] text-ink">
            {isLowConfidence ? "Let’s try that again" : item.category}
          </Text>

          {confidence !== null && (
            <Text className="mt-2 text-sm font-medium text-forest-muted">
              {isLowConfidence
                ? "The photo was not clear enough to identify safely."
                : `We found a clear match for ${item.name.toLowerCase()}.`}
            </Text>
          )}

          {isLowConfidence ? (
            <View className="mt-5 flex-row rounded-[20px] border border-[#F2D7C3] bg-[#FFF6EF] p-5">
              <View className="mr-3 mt-0.5 h-9 w-9 items-center justify-center rounded-full bg-[#FFF0E6]">
                <Feather name="camera" size={17} color="#B86635" />
              </View>
              <Text className="flex-1 text-[15px] font-semibold leading-6 text-ink">
                {RETAKE_MESSAGE}
              </Text>
            </View>
          ) : guidance ? (
            <View className="mt-5">
              <View className="flex-row items-center justify-between">
                <Text className="text-[11px] font-extrabold tracking-[1.2px] text-forest-muted">
                  YOUR NEXT STEPS
                </Text>
                <Pressable
                  onPress={() => setLanguagePickerVisible(true)}
                  accessibilityRole="button"
                  accessibilityLabel={`Change guidance language, currently ${languageName(selectedLanguage)}`}
                  className="flex-row items-center rounded-full bg-sage px-3 py-2 active:opacity-70"
                >
                  <Feather name="globe" size={14} color="#244A3C" />
                  <Text className="ml-1.5 text-xs font-extrabold text-forest">
                    {languageName(selectedLanguage)}
                  </Text>
                </Pressable>
              </View>
              {isTranslating && (
                <Text accessibilityLiveRegion="polite" className="mt-3 text-sm font-semibold text-forest-muted">
                  Downloading language support and translating guidance…
                </Text>
              )}
              {translationError && (
                <Text accessibilityLiveRegion="polite" className="mt-3 text-sm font-semibold text-[#B86635]">
                  {translationError}
                </Text>
              )}
              <View className="mt-3 gap-3">
                {displaySteps.map((step, index) => (
                  <View
                    key={`${index}-${step}`}
                    className="flex-row rounded-[20px] border border-[#E2E9E1] bg-white p-4"
                  >
                    <View className="mr-3 h-8 w-8 items-center justify-center rounded-full bg-card">
                      <Text className="text-sm font-extrabold text-forest">
                        {index + 1}
                      </Text>
                    </View>
                    <Text className="flex-1 pt-1 text-[15px] font-semibold leading-5 text-ink">
                      {step}
                    </Text>
                  </View>
                ))}
              </View>
              <View className="mt-4 flex-row items-center gap-2 px-1">
                <Feather name="shield" size={15} color="#627A6D" />
                <Text className="flex-1 text-xs leading-4 text-footer">
                  Based on verified Cambridge recycling guidance.
                </Text>
              </View>
              <Pressable
                onPress={toggleVoiceGuidance}
                accessibilityRole="switch"
                accessibilityState={{ checked: voiceGuidanceEnabled }}
                accessibilityLabel="Voice guidance"
                accessibilityHint={
                  voiceGuidanceEnabled
                    ? "Turns off voice guidance"
                    : "Reads this result aloud and turns on voice guidance"
                }
                className="mt-4 flex-row items-center justify-center rounded-[18px] bg-sage py-4 active:opacity-85"
              >
                <Feather
                  name={voiceGuidanceEnabled ? "volume-2" : "volume-x"}
                  size={19}
                  color="#244A3C"
                />
                <Text className="text-base font-extrabold text-forest">
                  {voiceGuidanceEnabled
                    ? "  Voice guidance on"
                    : "  Read guidance aloud"}
                </Text>
              </Pressable>
              {voiceGuidanceEnabled && (
                <Pressable
                  onPress={repeatSpeech}
                  accessibilityRole="button"
                  accessibilityLabel="Repeat disposal guidance"
                  className="mt-3 flex-row items-center justify-center gap-2 py-2"
                >
                  <Feather name="rotate-ccw" size={16} color="#244A3C" />
                  <Text className="text-sm font-bold text-forest">
                    Repeat guidance
                  </Text>
                </Pressable>
              )}
              <Pressable
                onPress={() => setScreen("finder")}
                accessibilityRole="button"
                accessibilityLabel="Find a recycling centre near you"
                className="mt-5 flex-row items-center justify-center rounded-[18px] border border-[#C9D5CA] bg-white py-4 active:bg-sage"
              >
                <Feather name="map-pin" size={19} color="#244A3C" />
                <Text className="text-base font-extrabold text-forest">
                  {"  Find a recycling centre"}
                </Text>
              </Pressable>
            </View>
          ) : (
            <View className="mt-5 rounded-[20px] bg-white p-5">
              <Text className="text-[10px] font-extrabold tracking-[1.2px] text-forest-muted">
                WHAT TO DO
              </Text>
              <Text className="mt-3 text-base font-semibold leading-6 text-ink">
                {item.action}
              </Text>
            </View>
          )}
          {isLowConfidence && (
            <Pressable
              onPress={toggleVoiceGuidance}
              accessibilityRole="switch"
              accessibilityState={{ checked: voiceGuidanceEnabled }}
              accessibilityLabel="Voice guidance"
              className="mt-4 flex-row items-center justify-center rounded-[18px] bg-sage py-4 active:opacity-85"
            >
              <Feather
                name={voiceGuidanceEnabled ? "volume-2" : "volume-x"}
                size={19}
                color="#244A3C"
              />
              <Text className="text-base font-extrabold text-forest">
                {voiceGuidanceEnabled
                  ? "  Voice guidance on"
                  : "  Read guidance aloud"}
              </Text>
            </Pressable>
          )}
          <Pressable
            onPress={() => {
              stopSpeech();
              void openCamera();
            }}
            className="mt-8 flex-row items-center justify-center rounded-[18px] bg-ink py-[17px] active:opacity-85"
          >
            <Feather name="camera" size={20} color="#B7D9A8" />
            <Text className="text-base font-extrabold text-white">
              {isLowConfidence ? "  Retake photo" : "  Scan another item"}
            </Text>
          </Pressable>
          <Pressable
            onPress={() => setScreen("home")}
            className="mt-5 flex-row items-center justify-center gap-2 py-3"
          >
            <Feather name="arrow-left" size={16} color="#244A3C" />
            <Text className="text-sm font-bold text-forest">Back home</Text>
          </Pressable>
        </ScrollView>
      )}
      </AppLanguageProvider>
    </SafeAreaView>
  );
}
