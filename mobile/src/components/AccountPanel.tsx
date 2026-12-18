import { AccountIcon } from "./Feedback";
import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import axios from "axios";

import {
  login,
  logout,
  restoreSession,
  retrySession,
  useIdentity,
} from "../features/session";

const roles = {
  applicant: "申请人",
  approver: "审批人",
  "flow-admin": "流程管理员",
};

export function SessionCooldown() {
  const cooldown = useIdentity((s) => s.cooldown);
  if (!cooldown) return null;
  return (
    <View style={{ backgroundColor: "#fff1d7", padding: 12 }}>
      <Text accessibilityLiveRegion="polite" style={styles.meta}>
        {cooldown === "refreshing"
          ? "正在恢复会话…"
          : cooldown === "ready"
            ? "会话续期仍受限，请手动重试。"
            : "会话续期受限，请稍候。"}
      </Text>
      {cooldown === "ready" && (
        <Pressable
          accessibilityRole="button"
          style={styles.button}
          onPress={() => void retrySession()}
        >
          <Text style={{ color: "white" }}>重试续期</Text>
        </Pressable>
      )}
    </View>
  );
}

export default function AccountPanel({
  children,
}: {
  children?: React.ReactNode;
}) {
  const { profile, expired, logoutNotice } = useIdentity();
  const [account, setAccount] = useState("");
  const [password, setPassword] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(true);
  const lock = useRef(false);
  const passwordField = useRef<React.ComponentRef<typeof TextInput>>(null);
  const [restoring, setRestoring] = useState(!profile && !expired);

  useEffect(() => {
    if (profile || expired) {
      setRestoring(false);
      setBusy(false);
      return;
    }
    let active = true;
    restoreSession()
      .then((session) => {
        if (active && session) {
          setNotice("已恢复登录");
        }
      })
      .catch(() => {
        if (active) setNotice("无法恢复会话，请重新登录");
      })
      .finally(() => {
        if (active) {
          setRestoring(false);
          setBusy(false);
        }
      });
    return () => {
      active = false;
    };
  }, [profile, expired]);

  async function submit() {
    if (lock.current || busy) return;
    lock.current = true;
    setBusy(true);
    setNotice("");
    try {
      if (profile) {
        await logout();
      } else {
        await login(account, password);
        setAccount("");
        setNotice("登录成功");
      }
    } catch (error) {
      const status = axios.isAxiosError(error)
        ? error.response?.status
        : undefined;
      setNotice(
        profile
          ? "本机凭证清除失败，请重试"
          : status === 401 || status === 400
            ? "账号或密码错误"
            : status === 429
              ? "操作频繁，请稍后再试"
              : "登录失败，请检查服务连接后重试",
      );
    } finally {
      setPassword("");
      lock.current = false;
      setBusy(false);
    }
  }

  const disabled = busy || (!profile && (!account.trim() || !password));
  if (restoring)
    return (
      <View style={{ gap: 10, paddingVertical: 30, alignItems: "center" }}>
        <ActivityIndicator color="#244e88" />
        <Text accessibilityLiveRegion="polite" style={styles.meta}>
          正在恢复会话…
        </Text>
      </View>
    );
  return (
    <>
      {!profile && <SessionCooldown />}
      {children}
      <View style={{ gap: 14, marginVertical: profile ? 4 : 16 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
          {profile && (
            <View
              style={{
                width: 54,
                height: 54,
                borderRadius: 27,
                backgroundColor: "#e6efff",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <AccountIcon />
            </View>
          )}
          <Text
            style={{
              color: "#182230",
              fontSize: 23,
              fontWeight: "700",
              flex: 1,
            }}
          >
            {profile?.name ?? "登录 Flowline"}
          </Text>
        </View>
        {profile ? (
          <Text style={styles.meta}>
            {profile.department} ·{" "}
            {profile.qualifications.map((q) => roles[q]).join(" / ")}
          </Text>
        ) : (
          <>
            <TextInput
              accessibilityLabel="账号"
              placeholder="账号"
              placeholderTextColor="#667085"
              autoCapitalize="none"
              autoCorrect={false}
              editable={!busy}
              style={styles.field}
              returnKeyType="next"
              onSubmitEditing={() => passwordField.current?.focus()}
              value={account}
              onChangeText={setAccount}
            />
            <TextInput
              accessibilityLabel="密码"
              placeholder="密码"
              placeholderTextColor="#667085"
              ref={passwordField}
              returnKeyType="done"
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              editable={!busy}
              style={styles.field}
              value={password}
              onChangeText={setPassword}
              onSubmitEditing={() => {
                if (!disabled) void submit();
              }}
            />
          </>
        )}
        {(expired || !!notice || !!logoutNotice) && (
          <Text
            accessibilityLiveRegion="polite"
            style={[styles.meta, { color: "#9a341c" }]}
          >
            {expired ? "会话失效，请重新登录" : logoutNotice || notice}
          </Text>
        )}

        <Pressable
          accessibilityRole="button"
          disabled={disabled}
          onPress={submit}
          style={({ pressed }) => [
            styles.button,
            profile && { backgroundColor: "#ffede9" },
            (disabled || pressed) && { opacity: 0.6 },
          ]}
        >
          <Text
            style={{
              color: profile ? "#a53c2b" : "white",
              fontSize: 17,
              fontWeight: "600",
            }}
          >
            {busy
              ? profile
                ? "正在退出…"
                : "正在登录…"
              : profile
                ? "退出登录"
                : "登录"}
          </Text>
        </Pressable>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  field: {
    backgroundColor: "white",
    borderWidth: 1,
    borderColor: "#cbd5e1",
    borderRadius: 12,
    color: "#182230",
    fontSize: 16,
    paddingHorizontal: 16,
    height: 52,
  },
  meta: { color: "#36526f", fontSize: 16, lineHeight: 24 },
  button: {
    backgroundColor: "#244e88",
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    minHeight: 54,
  },
});
