// Typecheck-only declarations: the real module is provided by the Paseo app. Only what client/ uses.
declare module 'react-native' {
  export const View: (props: any) => any;
  export const Text: (props: any) => any;
  export const Pressable: (props: { style?: object | ((state: { pressed: boolean }) => any); [key: string]: any }) => any;
  export const ScrollView: (props: any) => any;
  export type StyleProp<T> = any; export type ViewStyle = any; export type TextProps = any; export type TextInputProps = any;
  export type ScrollViewProps = any; export type FlatListProps<T> = any; export type TextInput = any; export type FlatList = any;
}
