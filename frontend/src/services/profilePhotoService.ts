import * as ImagePicker from "expo-image-picker";
import * as ImageManipulator from "expo-image-manipulator";
import api from "../config/api";

export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const MAX_EDGE = 1024;
const ALLOWED = ["image/jpeg", "image/jpg", "image/png", "image/webp"];

export type PhotoSource = "camera" | "library";

export class PhotoError extends Error {}

/** Ask for permission and let the user take or choose a photo, cropped to a square. */
export async function pickPhoto(source: PhotoSource): Promise<ImagePicker.ImagePickerAsset | null> {
  const perm =
    source === "camera"
      ? await ImagePicker.requestCameraPermissionsAsync()
      : await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!perm.granted) {
    throw new PhotoError(
      source === "camera"
        ? "Camera access is turned off. Allow it in Settings → Apps → TrustTrip → Permissions."
        : "Photo access is turned off. Allow it in Settings → Apps → TrustTrip → Permissions."
    );
  }
  const options: ImagePicker.ImagePickerOptions = {
    mediaTypes: ["images"],
    allowsEditing: true, // system crop screen
    aspect: [1, 1],
    quality: 1,
    exif: false,
  };
  const result =
    source === "camera" ? await ImagePicker.launchCameraAsync(options) : await ImagePicker.launchImageLibraryAsync(options);
  if (result.canceled || !result.assets?.[0]) return null;
  const asset = result.assets[0];
  const mime = (asset.mimeType || "").toLowerCase();
  if (mime && !ALLOWED.includes(mime)) {
    throw new PhotoError("Only JPG, PNG or WebP images are supported.");
  }
  return asset;
}

/** Resize to at most 1024 px and re-encode as JPEG (also drops EXIF metadata such as GPS). */
export async function preparePhoto(asset: ImagePicker.ImagePickerAsset): Promise<{ uri: string; width: number; height: number }> {
  const longest = Math.max(asset.width || 0, asset.height || 0);
  const actions: ImageManipulator.Action[] =
    longest > MAX_EDGE
      ? [{ resize: asset.width >= asset.height ? { width: MAX_EDGE } : { height: MAX_EDGE } }]
      : [];
  const out = await ImageManipulator.manipulateAsync(asset.uri, actions, {
    compress: 0.85,
    format: ImageManipulator.SaveFormat.JPEG,
  });
  return { uri: out.uri, width: out.width, height: out.height };
}

/** Upload as multipart/form-data with progress (0-1). Returns the updated public profile. */
export async function uploadPhoto(uri: string, onProgress?: (fraction: number) => void) {
  const form = new FormData();
  form.append("photo", { uri, name: "avatar.jpg", type: "image/jpeg" } as any);
  const res = await api.post("/profile/me/photo", form, {
    headers: { "Content-Type": "multipart/form-data" },
    transformRequest: (data) => data, // let React Native send the FormData as-is
    timeout: 90000,
    onUploadProgress: (e) => {
      if (onProgress && e.total) onProgress(Math.min(1, e.loaded / e.total));
    },
  });
  return res.data.user;
}

export async function removePhoto() {
  const res = await api.delete("/profile/me/photo", { timeout: 30000 });
  return res.data.user;
}
