import { Alert, Platform } from 'react-native';

/**
 * Asks a yes/no question. Uses window.confirm on web, where Alert buttons don't work. The yes button
 * is red (`destructive`) unless `style` is 'default', for a question that loses nothing.
 */
export function confirm(title: string, message: string, confirmLabel = 'Delete', style: 'destructive' | 'default' = 'destructive'): Promise<boolean> {
  if (Platform.OS === 'web') {
    return Promise.resolve(window.confirm(`${title}\n\n${message}`));
  }
  return new Promise((resolve) => {
    Alert.alert(title, message, [
      { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
      { text: confirmLabel, style, onPress: () => resolve(true) },
    ]);
  });
}
