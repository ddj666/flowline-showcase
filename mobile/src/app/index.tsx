import { useEffect } from "react";
import Workspace from "../components/Workspace";
import { router } from "expo-router";
import { businessEnabled, development } from "../platform/runtime";
import {
  AppState,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import Svg, { Path } from "react-native-svg";
import AccountPanel from "../components/AccountPanel";
import ApprovalIllustration from "../components/ApprovalIllustration";

import { QueryClientProvider } from "@tanstack/react-query";
import { queries, useIdentity, sessionForeground } from "../features/session";

export default function Welcome() {
  const profile = useIdentity((s) => s.profile);
  useEffect(() => {
    if (!businessEnabled) return;
    sessionForeground(AppState.currentState === "active");
    const sub = AppState.addEventListener("change", (state) =>
      sessionForeground(state === "active"),
    );
    return () => sub.remove();
  }, []);
  if (businessEnabled && profile)
    return (
      <QueryClientProvider client={queries}>
        <Workspace key={profile.contextId} profile={profile} />
      </QueryClientProvider>
    );
  return (
    <SafeAreaView style={styles.screen}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.page}
      >
        <View style={styles.brand}>
          <View style={styles.mark}>
            <Svg width={25} height={25} viewBox="0 0 24 24" fill="none">
              <Path
                d="M7 3v4m10-4v4M7 17v4m10-4v4M5 7h14v10H5zM9 12h6"
                stroke="white"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </Svg>
          </View>
          <Text style={styles.wordmark}>
            Flow<Text style={styles.line}>line</Text>
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => router.navigate("/status")}
            style={styles.status}
          >
            <Text style={styles.statusText}>服务状态</Text>
          </Pressable>
        </View>
        {!businessEnabled ? (
          <LoginIntro />
        ) : (
          <QueryClientProvider client={queries}>
            <AccountPanel>
              <LoginIntro />
            </AccountPanel>
          </QueryClientProvider>
        )}
        <Pressable
          accessibilityRole="button"
          onPress={() => router.navigate("/example")}
          style={({ pressed }) => [
            styles.button,
            businessEnabled && { backgroundColor: "#e7effc" },
            pressed && styles.pressed,
          ]}
        >
          <Text style={[styles.action, businessEnabled && { color: "#244e88" }]}>
            查看示例申请
          </Text>
          <Svg width={21} height={21} viewBox="0 0 24 24" fill="none">
            <Path
              d="M4 12h16m-7-7 7 7-7 7"
              stroke={!businessEnabled ? "white" : "#244e88"}
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </Svg>
        </Pressable>
        {development ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => router.navigate("/storage")}
            style={{
              minHeight: 48,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Text style={styles.statusText}>加密存储验证</Text>
          </Pressable>
        ) : (
          <Text style={styles.note}>示例申请仅供预览，不会提交审批</Text>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  page: {
    flexGrow: 1,
    width: "100%",
    maxWidth: 520,
    alignSelf: "center",
    paddingHorizontal: 26,
    paddingTop: 20,
    paddingBottom: 26,
  },
  brand: { flexDirection: "row", alignItems: "center", gap: 10 },
  mark: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: "#244e88",
    alignItems: "center",
    justifyContent: "center",
  },
  wordmark: {
    fontSize: 24,
    fontWeight: "700",
    letterSpacing: -0.7,
    color: "#182230",
  },
  line: { color: "#344054", fontWeight: "500" },
  status: {
    marginLeft: "auto",
    minHeight: 48,
    justifyContent: "center",
    paddingHorizontal: 6,
  },
  statusText: { color: "#244e88", fontSize: 15, fontWeight: "600" },
  intro: {
    flexGrow: 1,
    justifyContent: "center",
    alignItems: "center",
    paddingVertical: 18,
  },
  title: {
    marginTop: 12,
    fontSize: 32,
    fontWeight: "700",
    color: "#182230",
    letterSpacing: 1,
  },
  subtitle: {
    marginTop: 12,
    fontSize: 16,
    lineHeight: 26,
    textAlign: "center",
    color: "#53657b",
  },
  button: {
    flexDirection: "row",
    gap: 12,
    alignItems: "center",
    justifyContent: "center",
    minHeight: 56,
    paddingVertical: 14,
    borderRadius: 16,
    backgroundColor: "#244e88",
  },
  pressed: { backgroundColor: "#172f57" },
  action: { fontSize: 17, fontWeight: "600", color: "white" },
  note: { textAlign: "center", marginTop: 16, fontSize: 13, color: "#667085" },
});

function LoginIntro() {
  return (
    <View style={styles.intro}>
      <View style={{ width: !businessEnabled ? "90%" : 184 }}>
        <ApprovalIllustration />
      </View>
      <Text accessibilityRole="header" style={styles.title}>
        移动采购审批
      </Text>
      <Text style={styles.subtitle}>核对采购明细，跟进每一步审批。</Text>
    </View>
  );
}
