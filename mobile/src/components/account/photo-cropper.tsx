import { Image } from 'expo-image';
import { useRef, useState } from 'react';
import { PanResponder, Pressable, Text, View, type GestureResponderEvent } from 'react-native';

import { useDashboardColors } from '@/components/stats/dashboard-theme';
import { Icon, scaled } from '@/components/ui';
import { cropFractions, initialView, MAX_ZOOM, MIN_ZOOM, panBy, shownSize, ZOOM_STEP, zoomTo, type CropView } from '@/lib/avatar-crop';

import { ActionButton } from './account-ui';

export type PickedPhoto = { uri: string; width: number; height: number; mimeType: string };

/** Distance between the first two fingers, for pinching. */
function pinchDistance(event: GestureResponderEvent): number | null {
  const touches = event.nativeEvent.touches;
  if (!touches || touches.length < 2) return null;
  return Math.hypot(touches[0].pageX - touches[1].pageX, touches[0].pageY - touches[1].pageY);
}

/**
 * Crop a photo to a circle: drag to move it, pinch or use − and + to zoom. Shows the photo as it will
 * look before anything is uploaded. `onDone` gets the crop as fractions of the photo.
 */
export function PhotoCropper({
  photo,
  onDone,
  onCancel,
  busy,
}: {
  photo: PickedPhoto;
  onDone: (crop: { x: number; y: number; size: number }) => void;
  onCancel: () => void;
  busy?: boolean;
}) {
  const colors = useDashboardColors();
  const frame = scaled(280);
  const [view, setView] = useState<CropView>(() => initialView(photo.width, photo.height, frame));
  /** Where the gesture was at the last move: each move applies only what changed since. */
  const last = useRef<{ dx: number; dy: number; pinch: number | null }>({ dx: 0, dy: 0, pinch: null });

  // The handlers read the ref only during a gesture, never while rendering.
  // eslint-disable-next-line react-hooks/refs
  const [responder] = useState(() =>
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (event) => {
        last.current = { dx: 0, dy: 0, pinch: pinchDistance(event) };
      },
      onPanResponderMove: (event, gesture) => {
        const distance = pinchDistance(event);
        const before = last.current;
        last.current = { dx: gesture.dx, dy: gesture.dy, pinch: distance };
        if (distance !== null) {
          // Pinching: zoom by how much the fingers moved apart since the last move.
          if (before.pinch) setView((v) => zoomTo(v, v.zoom * (distance / before.pinch!)));
          return;
        }
        if (before.pinch !== null) return; // a finger was lifted: start dragging from here
        setView((v) => panBy(v, gesture.dx - before.dx, gesture.dy - before.dy));
      },
    }),
  );

  const shown = shownSize(view);
  const ring = frame; // dims everything outside the circle
  const zoomBy = (step: number) => setView((v) => zoomTo(v, v.zoom + step));

  return (
    <View className="items-center gap-4">
      <View
        {...responder.panHandlers}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel="Photo crop. Drag to move the photo, pinch to zoom."
        accessibilityValue={{ text: `Zoom ${Math.round(view.zoom * 100)}%` }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={(e) => zoomBy(e.nativeEvent.actionName === 'increment' ? ZOOM_STEP : -ZOOM_STEP)}
        testID="photo-crop-frame"
        style={{ width: frame, height: frame, overflow: 'hidden', borderRadius: scaled(16), backgroundColor: colors.raised }}
      >
        <Image
          source={{ uri: photo.uri }}
          style={{ position: 'absolute', left: view.offsetX, top: view.offsetY, width: shown.width, height: shown.height }}
          contentFit="fill"
        />
        <View
          pointerEvents="none"
          style={{
            position: 'absolute',
            left: -ring,
            top: -ring,
            width: frame + ring * 2,
            height: frame + ring * 2,
            borderRadius: frame / 2 + ring,
            borderWidth: ring,
            borderColor: 'rgba(0,0,0,0.55)',
          }}
        />
        <View
          pointerEvents="none"
          style={{ position: 'absolute', left: 0, top: 0, width: frame, height: frame, borderRadius: frame / 2, borderWidth: 2, borderColor: colors.accent }}
        />
      </View>

      <View className="flex-row items-center gap-4">
        <Pressable
          onPress={() => zoomBy(-ZOOM_STEP)}
          disabled={view.zoom <= MIN_ZOOM}
          accessibilityRole="button"
          accessibilityLabel="Zoom out"
          className="h-11 w-11 items-center justify-center rounded-full"
          style={{ backgroundColor: colors.raised, opacity: view.zoom <= MIN_ZOOM ? 0.4 : 1 }}
        >
          <Icon name="remove" size={22} color={colors.ink} />
        </Pressable>
        <Text className="w-14 text-center text-sm font-semibold" style={{ color: colors.muted }}>
          {`${Math.round(view.zoom * 100)}%`}
        </Text>
        <Pressable
          onPress={() => zoomBy(ZOOM_STEP)}
          disabled={view.zoom >= MAX_ZOOM}
          accessibilityRole="button"
          accessibilityLabel="Zoom in"
          className="h-11 w-11 items-center justify-center rounded-full"
          style={{ backgroundColor: colors.raised, opacity: view.zoom >= MAX_ZOOM ? 0.4 : 1 }}
        >
          <Icon name="add" size={22} color={colors.ink} />
        </Pressable>
      </View>
      <Text className="text-center text-sm" style={{ color: colors.muted }}>
        Drag to move the photo. Pinch or use − and + to zoom.
      </Text>

      <View className="w-full flex-row gap-3">
        <View className="flex-1">
          <ActionButton label="Cancel" tone="plain" onPress={onCancel} disabled={busy} />
        </View>
        <View className="flex-1">
          <ActionButton label="Use photo" icon="checkmark" onPress={() => onDone(cropFractions(view))} busy={busy} />
        </View>
      </View>
    </View>
  );
}
