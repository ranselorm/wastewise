# Wastewise technical report brief

**Project:** Wastewise — Cambridge-focused smart waste classification and recycling guidance app  
**Build reviewed:** Android release built locally on 20 November 2026  
**App package:** `com.ranselorm.wastewise`  
**Current branch:** `feature/offline-map-pack`

## 1. Executive technical summary

Wastewise is an Android-first React Native/Expo application that identifies a photographed waste item, checks whether the result is sufficiently reliable, and presents Cambridge-specific disposal guidance. The decision-making path is deliberately split:

```text
photo or gallery image
  -> MobileNetV3-Small image classifier, on device
  -> confidence and runner-up margin safety gate
  -> locally stored, verified Cambridge guidance facts
  -> optional on-device Llama wording layer
  -> accessible disposal result, read aloud if requested
```

The vision model chooses only one of nine broad material categories. It does **not** choose a bin. The app's local policy layer selects the actual disposal facts. Llama is constrained to make those already selected facts friendlier to read. If Llama cannot run, the exact verified facts are displayed instead.

This design prevents a low-confidence classification or a language model from inventing a disposal route. A scan with insufficient confidence asks the user to retake the photo rather than guessing.

## 2. Platform and implementation stack

| Layer | Technology | Purpose |
| --- | --- | --- |
| Mobile UI | Expo SDK 57.0.24, React Native 0.86.3, React 19.2.3, TypeScript | Cross-platform application UI and state handling. |
| Android code | Kotlin and Gradle | Native bridges for ExecuTorch and ML Kit. |
| On-device inference | ExecuTorch Android 1.5.1 | Runs the classifier and Llama locally. |
| Vision backbone | PyTorch MobileNetV3-Small | Nine-class waste-image classification. |
| Language model | Meta Llama 3.2 1B Instruct | Turns selected facts into concise, user-friendly wording. |
| Styling | NativeWind 4.2.7 | Utility-first React Native styling. |
| Online map | react-native-maps 1.27.2 + Google Maps Android SDK | Live map, markers, user location and route polyline. |
| Offline map | MapLibre React Native 11.5.1 + MapTiler Streets style | Downloaded Cambridge street-map pack and markers. |
| Translation | Google ML Kit Translate 17.0.3 | On-device English-to-selected-language translation after initial language-model download. |
| Storage | AsyncStorage | Scan history, selected language, saved centres, last location and saved bin-calendar data. |
| Accessibility | expo-speech, React Native accessibility APIs | Voice guidance, TalkBack announcements, labels and live status updates. |
| Notifications | expo-notifications | Optional 7:00 PM evening-before bin reminders. |

The app is configured for portrait Android use, with minimum Android SDK 24 and target/compile SDK 36. The current local release was built for `arm64-v8a` only.

## 3. Model inventory and exact packaged sizes

All sizes below are from the current local project/build, not estimates.

| Artifact | Format / role | Exact bytes | Approximate size | Included in current Android assets? |
| --- | --- | ---: | ---: | --- |
| Llama 3.2 1B 4-bit | ExecuTorch `.pte`; local guidance wording | 827,521,024 | 789 MiB | Yes |
| Llama tokenizer | SentencePiece `.model` | 2,183,982 | 2.08 MiB | Yes |
| MobileNetV3-Small v4 | ExecuTorch `.pte`; active nine-class classifier | 6,142,244 | 5.86 MiB | Yes |
| MobileNetV3-Small v3 | ExecuTorch `.pte`; superseded classifier asset | 6,142,244 | 5.86 MiB | Yes, but not used at runtime |
| Current arm64 release APK | Installable Android package | 835,163,052 | 796.5 MiB | N/A |

The active classifier is v4. The v3 file remains packaged but is not loaded by the native module; removing it in a later cleanup would save approximately 5.86 MiB. The 4-bit Llama model accounts for almost all of the APK size.

### Llama comparison

| Model export | Size | Outcome |
| --- | ---: | --- |
| Original Hugging Face Llama 3.2 1B source download | about 4.95 GB | Used for local source-model testing; not suitable for the app. |
| ExecuTorch 4-bit export | 789 MiB | Chosen and packaged in the app. |
| ExecuTorch 8-bit experiment | about 1.4 GB | Tested but rejected as too large and not sufficiently more reliable for disposal guidance. |

The selected Llama export uses XNNPACK CPU execution, 4-bit weights for embeddings, 8-bit activations/4-bit weights for linear layers, custom attention and KV cache, and a 256-token export sequence length. In Android generation, Wastewise uses temperature `0.0`, a 512-token context limit, and a maximum of 120 newly generated tokens. Generation is serialised to one request at a time.

## 4. Vision model and evaluation

### Active classifier

The active model is a transfer-learned **MobileNetV3-Small v4** exported from PyTorch to ExecuTorch. It accepts one RGB image tensor in channels-first format `[1, 3, 224, 224]`.

The app performs the same preprocessing as training:

1. Resize so the shorter image side is 256 pixels.
2. Take a centred `224 × 224` crop.
3. Scale RGB values to 0–1.
4. Apply ImageNet normalisation: mean `[0.485, 0.456, 0.406]`, standard deviation `[0.229, 0.224, 0.225]`.
5. Run local inference through ExecuTorch and use softmax to derive probabilities.

The nine output classes, in native-model order, are: `battery`, `e-waste`, `general_waste`, `glass`, `metal`, `organic_waste`, `paper_cardboard`, `plastic`, and `textile`.

### v4 held-out test result

The current report is based on a 1,695-image untouched v4 test split. Overall accuracy is **86.55%**. Macro F1 is **86.25%** and weighted F1 is **86.65%**.

| Class | Test images | Precision | Recall | F1 |
| --- | ---: | ---: | ---: | ---: |
| Battery | 180 | 96.65% | 96.11% | 96.38% |
| E-waste | 255 | 93.92% | 96.86% | 95.37% |
| General waste | 180 | 92.26% | 79.44% | 85.37% |
| Glass | 180 | 85.62% | 72.78% | 78.68% |
| Metal | 180 | 84.00% | 81.67% | 82.82% |
| Organic waste | 180 | 91.07% | 85.00% | 87.93% |
| Paper/cardboard | 180 | 85.48% | 88.33% | 86.89% |
| Plastic | 180 | 65.81% | 85.56% | 74.40% |
| Textile | 180 | 87.91% | 88.89% | 88.40% |

The model was trained for 12 epochs. The best recorded validation accuracy was **87.36%** at epoch 11. The weakest current F1 score is plastic (74.40%); this and glass are report-worthy limitations. The app deliberately uses confidence gating rather than presenting every top prediction as a reliable disposal decision.

### Safety gate in the shipping app

The mobile app uses stricter runtime thresholds than a bare “top prediction” result:

- Standard categories: minimum confidence **65%**.
- E-waste: minimum confidence **65%**.
- Battery: minimum confidence **70%**.
- The leading class must be at least **15 percentage points** above the runner-up.
- If any condition fails, Wastewise asks for a clearer retake and does not ask Llama to produce guidance.

This is important to report: test accuracy is a model-level metric; the safety gate is a product-level safeguard for ambiguous real photos.

## 5. Guidance, Llama and safety design

The policy layer contains reviewed Cambridge-specific fact packs for all nine supported categories. It selects title and exact disposal steps locally before any Llama call.

Llama never receives the image, raw camera content, full policy database, or responsibility for selecting a bin, recycling centre or route. It receives only the short fact pack already chosen by code and is instructed not to add or remove advice. If native loading or generation fails, the app uses the selected fact pack verbatim.

Local wording checks were used to test the fact-preservation gate across the eight original supported routes. The results should be described honestly: the current prompt/fact pack passed the defined eight-route local gate, but this is not proof of zero hallucinations or of performance on unrestricted user prompts. The verified policy code remains the source of truth.

## 6. Mapping and local-finder architecture

### Online finder

- Uses Google Maps on Android for live tiles, current location, recycling-centre markers and route polyline.
- A Google Maps Android API key is injected only at Android build time; it is not stored in source control.
- In-app driving directions use a small Node/Cloud Run routing service rather than exposing the Google Routes API key in the app.
- The service accepts only the three verified destinations (Milton, Thriplow and Witchford), rejects origins more than 60 km from Cambridge, limits requests to 30 per IP per minute, and times out upstream route calls after 10 seconds.
- The routing service returns only route geometry, distance and duration. It does not persist requests.

### Offline finder

- Uses MapLibre, not Google Maps, for the actual downloaded street map.
- Downloads a persistent Cambridge pack automatically on a usable non-cellular connection; no download button is required.
- Pack bounds are longitude `0.015–0.245`, latitude `52.155–52.270`, covering Cambridge; zoom range is 10–15.
- MapLibre limits the pack to 20,000 tiles and reports download progress.
- Saved centre data and last known location are stored locally through AsyncStorage.
- If the street pack has not yet downloaded or live connectivity is unavailable, the app still provides a bundled geographic overview and the verified centre list. It never attempts to falsely show online directions while offline.

The actual downloaded tile-pack size varies with the tile provider and cache state, so it should be measured on a representative device before quoting a number in the final report. It is **not** part of the 796.5 MiB base APK.

### Important distinction for the report

These are two different features that work together:

1. **Live Google map and routing** require usable internet and provide a live visual map plus driving directions.
2. **Offline MapLibre map and saved centres** continue to provide the downloaded Cambridge map and centre information without internet. Offline routing is not implemented because it requires a separate local routing graph and routing engine, which would materially increase implementation complexity and storage requirements.

## 7. Bin collection and reminders

- The bin-calendar feature validates Cambridge (`CB`) postcodes.
- It retrieves addresses and up to 12 upcoming collection entries from Greater Cambridge’s bin-calendar endpoint.
- The selected address, UPRN and returned dates are cached locally, so previously loaded information remains visible if the network is unavailable.
- Users can enable local notifications at 7:00 PM on the evening before a collection.
- Council data are online data and should be refreshed; the UI advises users to check the council service before relying on a date.

## 8. Translation and accessibility

### Translation

Wastewise uses Google ML Kit Translate locally on Android. English is the source language. The first use of a selected target language downloads that language model; subsequent translations for that pair can run on the device without a translation API key or translation server. The language selection is persisted with AsyncStorage.

The size of a downloaded ML Kit language model is device/language dependent and is not bundled in the APK, so it should not be reported as a fixed application-size figure without measuring the selected language on a test device.

### Accessibility

- Interactive controls expose accessibility roles, labels, state and live status messages.
- Voice guidance uses `expo-speech`, preferring an installed British English enhanced voice where available.
- When Android TalkBack is enabled, Wastewise uses `announceForAccessibility` instead of competing with the screen reader using a second voice.
- Voice guidance is output/read-aloud support. **Speech recognition or voice-command control is not currently implemented** and should not be claimed in the report.

## 9. Local data, privacy and permissions

The app requests camera/photo access for scanning, foreground location for ordering nearby centres, notifications for optional reminders, and audio-record permission declared in the Android app. Scan history, selected language, saved centres, last known location and cached bin selections are held locally in AsyncStorage.

The classifier runs locally and the photo is not uploaded for classification. Llama runs locally and is given text facts, not photos. Online features are separate and have clear network dependencies: Google map tiles, Google Routes through the protected service, council bin-calendar data, the first ML Kit translation-model download, and the first offline-map-pack download.

## 10. Build and deployment facts

- Current application version: `1.0.0` / Android `versionCode 1`.
- Current local release APK: 835,163,052 bytes (796.5 MiB), arm64 only.
- The release uses a debug signing configuration at present; this is suitable for internal testing but must be replaced with a managed production signing key before a public store release.
- The production size is dominated by the bundled Llama model. This is expected for a fully local 1B model and should be acknowledged as a trade-off between offline capability and download/storage footprint.
- The downloaded offline map and ML Kit language models add post-install storage outside the base APK.

## 11. Evidence and limitations to state clearly

### Evidence available now

- MobileNet v4 held-out test report: 1,695 images, 86.55% accuracy.
- Model assets and generated Android release are present and build successfully.
- The routing endpoint was checked with a Cambridge test origin and returned a valid `HTTP 200` route.
- Offline MapLibre street map was demonstrated after its Cambridge pack downloaded.
- The app includes graceful fallbacks for unavailable Llama, no usable map connection and unavailable location.

### Do not claim without further measurement

- 100% classification accuracy or perfect performance on real-world photos.
- Zero Llama hallucinations.
- Fixed inference time, Llama response time, memory consumption, battery impact, offline-pack size or translation-model size; these require repeatable device measurements.
- Fully offline bin-calendar refreshes, live Google maps, in-app directions or first-time translation download.
- Voice-command support; the current feature is voice output and TalkBack compatibility.

## 12. Recommended report wording

> Wastewise combines on-device visual classification with a code-controlled local policy layer. A MobileNetV3-Small model classifies nine waste categories directly on the phone, while confidence and runner-up checks reject uncertain scans. The app, rather than the language model, chooses reviewed Cambridge disposal guidance. A quantised Llama 3.2 1B model then improves the wording locally, with a deterministic factual fallback if generation is unavailable. The app also combines a live Google-map finder and online directions with a separately downloaded MapLibre Cambridge map for offline centre information. This separation preserves useful local functionality when the network is unavailable while avoiding unverified disposal advice.

## 13. Source files for report evidence

- `ml/reports/v4/classification_report.json` — held-out vision-model metrics.
- `ml/models/v4/training_history.json` — training/validation history.
- `android/app/src/main/java/com/ranselorm/wastewise/WastewiseClassifierModule.kt` — active model, classes and preprocessing.
- `android/app/src/main/java/com/ranselorm/wastewise/WastewiseLlamaModule.kt` — Llama generation settings and fallback boundary.
- `services/disposalPolicy.ts` — confidence/margin thresholds and selected factual guidance.
- `services/offlineMap.ts` and `components/OfflineStreetMap.tsx` — MapLibre offline-map implementation.
- `services/routing.ts` and `server/routing/index.mjs` — protected online-routing implementation.
- `android/app/src/main/java/com/ranselorm/wastewise/WastewiseTranslationModule.kt` — ML Kit translation implementation.
- `services/speechService.ts` — read-aloud and TalkBack behaviour.
