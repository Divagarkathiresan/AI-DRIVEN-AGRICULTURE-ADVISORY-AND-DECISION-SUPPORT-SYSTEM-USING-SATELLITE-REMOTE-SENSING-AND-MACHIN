import React, { useEffect, useRef, useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { Redirect, router } from "expo-router";
import { Controller, useForm, useWatch } from "react-hook-form";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { z } from "zod";

import { Illustration } from "@/components/illustrations";
import { AppButton, Card, FieldInput } from "@/components/ui";
import { useToast } from "@/components/toast";
import { sendOtpToPhone, verifyOtpWithBackend } from "@/services/api";
import { ApiError } from "@/services/api/client";
import { sessionExpiredMessage } from "@/utils/authSession";
import { hasSentOtpFor, secondsUntilOtpRetry, type OtpChallenge, type OtpRequest } from "@/utils/otpFlow";
import { useAppStore } from "@/store/appStore";
import { palette } from "@/theme/agriculture";
import type { AccountRole } from "@/types/domain";

const phoneSchema = z.object({
  role: z.enum(["farmer", "buyer"]),
  phone: z.string().regex(/^[0-9]{10}$/, "Enter a valid 10 digit phone number"),
});

const registerSchema = phoneSchema.extend({
  name: z.string().trim().min(2, "Enter your full name").max(100),
});

const otpSchema = z.object({
  otp: z.string().regex(/^[0-9]{6}$/, "Enter the 6 digit OTP"),
});

type PhoneForm = z.infer<typeof phoneSchema>;
type RegisterForm = z.infer<typeof registerSchema>;
type OtpForm = z.infer<typeof otpSchema>;

let pendingOtp: OtpRequest | undefined;
const otpChallenges = new Map<string, OtpChallenge>();

async function requestOtp(payload: OtpRequest) {
  try {
    const { test_otp, retryAfter } = await sendOtpToPhone(payload);
    const now = Date.now();
    otpChallenges.set(payload.phone, { resendAt: now + retryAfter * 1000, testCode: test_otp, sentFor: payload, sentUntil: now + 600_000 });
  } catch (error) {
    if (error instanceof ApiError && error.status === 429) {
      const current = otpChallenges.get(payload.phone);
      otpChallenges.set(payload.phone, {
        ...current,
        resendAt: Date.now() + (error.retryAfterSeconds ?? 60) * 1000,
      });
    }
    throw error;
  }
}


function openOtp(payload: OtpRequest) {
  pendingOtp = payload;
  router.push("/otp");
}

function useOtpSend(phoneNumber: string, registration = false) {
  const toast = useToast();
  const sending = useRef(false);
  const [now, setNow] = useState(Date.now);
  const remaining = secondsUntilOtpRetry(otpChallenges.get(phoneNumber)?.resendAt, now);
  useEffect(() => {
    if (!remaining) return;
    const timer = setTimeout(() => setNow(Date.now()), 1000);
    return () => clearTimeout(timer);
  }, [now, remaining]);

  const submit = async (request: OtpRequest) => {
    if (sending.current || secondsUntilOtpRetry(otpChallenges.get(request.phone)?.resendAt) > 0) return;
    sending.current = true;
    try {
      await requestOtp(request);
      if (registration) toast.show("OTP sent. Verify your phone to create your account.", "success");
      openOtp(request);
    } catch (error) {
      toast.show(error instanceof Error ? error.message : "Unable to send OTP.", "error");
      if (error instanceof ApiError && error.status === 429 && hasSentOtpFor(otpChallenges.get(request.phone), request)) {
        openOtp(request);
      }
    } finally {
      setNow(Date.now());
      sending.current = false;
    }
  };
  return { submit, remaining };
}

function AuthShell({ children, title, subtitle, art = "login-farm" }: { children: React.ReactNode; title: string; subtitle: string; art?: "login-farm" | "otp-landscape" }) {
  return (
    <ScrollView style={styles.background} contentContainerStyle={styles.authPage} keyboardShouldPersistTaps="handled">
      <View style={styles.shell}>
        <Text style={styles.brand}>Smart Agriculture AI</Text>
        <Card style={styles.authCard}>
          <Text style={styles.subtitle}>{title}</Text>
          <Text style={styles.caption}>{subtitle}</Text>
          {children}
        </Card>
      </View>
      <View style={styles.bottomArt}>
        <Illustration name={art} height={210} />
      </View>
    </ScrollView>
  );
}

function RolePicker({ value, onChange }: { value: AccountRole; onChange: (role: AccountRole) => void }) {
  return (
    <View style={styles.rolePicker} accessibilityRole="radiogroup">
      {(["farmer", "buyer"] as const).map((role) => (
        <Pressable
          key={role}
          accessibilityRole="radio"
          aria-checked={value === role}
          style={[styles.roleOption, value === role && styles.selectedRole]}
          onPress={() => onChange(role)}
        >
          <Text style={styles.roleLabel}>{role === "farmer" ? "Farmer" : "Buyer"}</Text>
        </Pressable>
      ))}
    </View>
  );
}

export function LoginScreen() {
  const sessionExpired = useAppStore((state) => state.sessionExpired);
  const { control, handleSubmit, formState } = useForm<PhoneForm>({
    resolver: zodResolver(phoneSchema),
    defaultValues: { phone: "", role: "farmer" },
  });

  const phone = useWatch({ control, name: "phone" });
  const { submit, remaining } = useOtpSend(`+91${phone}`);

  return (
    <AuthShell title="Welcome Back! 👋" subtitle="Enter your mobile number to continue">
      {sessionExpired && <Text accessibilityRole="alert" style={styles.otpErrorText}>{sessionExpiredMessage}</Text>}
      <Controller control={control} name="role" render={({ field }) => (
        <RolePicker value={field.value} onChange={field.onChange} />
      )} />
      <Controller
        control={control}
        name="phone"
        render={({ field, fieldState }) => (
          <FieldInput
            left={<Text style={styles.prefix}>+91</Text>}
            label="+91 | Enter mobile number"
            value={field.value}
            onChangeText={(value) => field.onChange(value.replace(/\D/g, ""))}
            keyboardType="number-pad"
            maxLength={10}
            error={fieldState.error?.message}
          />
        )}
      />
      <AppButton title={remaining ? `Try again in ${remaining}s` : "Send OTP"} loading={formState.isSubmitting} disabled={remaining > 0}
        onPress={() => handleSubmit((values) => submit({ ...values, phone: `+91${values.phone}` }))()} />
      {remaining > 0 && <AppButton title="I already have a code" variant="ghost"
        onPress={() => handleSubmit((values) => openOtp({ ...values, phone: `+91${values.phone}` }))()} />}
      <Text style={styles.securityText}>We will send you a 6 digit OTP on your mobile number</Text>
      <AppButton title="Create Account" variant="ghost" onPress={() => router.push("/register" as never)} />
    </AuthShell>
  );
}

export function RegisterScreen() {
  const { control, handleSubmit, formState } = useForm<RegisterForm>({
    resolver: zodResolver(registerSchema),
    defaultValues: { name: "", phone: "", role: "farmer" },
  });

  const phone = useWatch({ control, name: "phone" });
  const { submit, remaining } = useOtpSend(`+91${phone}`, true);

  return (
    <AuthShell title="Create Account" subtitle="Register with OTP authentication">
      <Controller control={control} name="role" render={({ field }) => (
        <RolePicker value={field.value} onChange={field.onChange} />
      )} />
      <Controller
        control={control}
        name="name"
        render={({ field, fieldState }) => (
          <FieldInput label="Name" value={field.value} onChangeText={field.onChange} error={fieldState.error?.message} />
        )}
      />
      <Controller
        control={control}
        name="phone"
        render={({ field, fieldState }) => (
          <FieldInput
            label="Phone Number"
            value={field.value}
            onChangeText={(value) => field.onChange(value.replace(/\D/g, ""))}
            keyboardType="number-pad"
            maxLength={10}
            error={fieldState.error?.message}
            left={<Text style={styles.prefix}>+91</Text>}
          />
        )}
      />
      <AppButton title={remaining ? `Try again in ${remaining}s` : "Register"} loading={formState.isSubmitting} disabled={remaining > 0}
        onPress={() => handleSubmit((values) => submit({ ...values, phone: `+91${values.phone}` }))()} />
      {remaining > 0 && <AppButton title="I already have a code" variant="ghost"
        onPress={() => handleSubmit((values) => openOtp({ ...values, phone: `+91${values.phone}` }))()} />}
      <AppButton title="Already registered? Login" variant="ghost" onPress={() => router.push("/login" as never)} />
    </AuthShell>
  );
}

export function OtpScreen() {
  const [otpRequest] = useState(() => pendingOtp);
  const { phone, name, role } = otpRequest ?? {};
  const toast = useToast();
  const otpInputRef = useRef<TextInput>(null);
  const setAuthenticated = useAppStore((state) => state.setAuthenticated);
  const pending = useRef(false);
  const [resending, setResending] = useState(false);
  const phoneNumber = typeof phone === "string" ? phone : "";
  const selectedRole = role === "buyer" ? "buyer" : "farmer";
  const [challenge, setChallenge] = useState(() => otpChallenges.get(phoneNumber));
  const [now, setNow] = useState(Date.now);
  const remaining = secondsUntilOtpRetry(challenge?.resendAt, now);
  const { control, handleSubmit, formState, reset } = useForm<OtpForm>({
    resolver: zodResolver(otpSchema),
    defaultValues: { otp: "" },
  });

  useEffect(() => {
    if (!remaining) return;
    const timeout = setTimeout(() => setNow(Date.now()), 1000);
    return () => clearTimeout(timeout);
  }, [now, remaining]);

  const onSubmit = async ({ otp }: OtpForm) => {
    if (!phoneNumber || pending.current) return;
    pending.current = true;
    try {
      const login = await verifyOtpWithBackend({ phone: phoneNumber, otp, ...(name ? { name, role: selectedRole } : {}) });
      await setAuthenticated(login);
      otpChallenges.delete(phoneNumber);
      pendingOtp = undefined;
      router.replace(login.role === "buyer" ? "/buyer-portal" : "/homepage");
    } catch (error) {
      toast.show(error instanceof Error ? error.message : "OTP verification failed.", "error");
    } finally {
      pending.current = false;
    }
  };

  const resend = async () => {
    if (!phoneNumber || pending.current || (challenge?.resendAt ?? 0) > Date.now()) return;
    pending.current = true;
    setResending(true);
    try {
      await requestOtp({ phone: phoneNumber, role: selectedRole, name });
      reset();
      toast.show("A new code has been sent.", "success");
    } catch (error) {
      toast.show(error instanceof Error ? error.message : "Unable to resend OTP.", "error");
    } finally {
      setChallenge(otpChallenges.get(phoneNumber));
      setNow(Date.now());
      setResending(false);
      pending.current = false;
    }
  };

  if (!otpRequest) return <Redirect href="/login" />;

  return (
    <AuthShell title="Verify OTP" subtitle={`Enter the 6 digit code for ${phoneNumber || "your phone"}`} art="otp-landscape">
      <Controller
        control={control}
        name="otp"
        render={({ field, fieldState }) => (
          <>
            <Pressable accessible={false} onPress={() => otpInputRef.current?.focus()} style={styles.otpBoxes}>
              {Array.from({ length: 6 }).map((_, index) => (
                <View key={index} style={[styles.otpBox, fieldState.error && styles.otpError]}>
                  <Text style={styles.otpDigit}>{field.value?.[index] || ""}</Text>
                </View>
              ))}
              <TextInput
                ref={otpInputRef}
                value={field.value}
                onChangeText={(value) => field.onChange(value.replace(/\D/g, "").slice(0, 6))}
                keyboardType="number-pad"
                inputMode="numeric"
                textContentType="oneTimeCode"
                autoComplete="one-time-code"
                maxLength={6}
                autoFocus
                accessibilityLabel="6 digit code"
                style={styles.otpInputOverlay}
              />
            </Pressable>
            {!!fieldState.error?.message && <Text style={styles.otpErrorText}>{fieldState.error.message}</Text>}
          </>
        )}
      />
      {challenge?.testCode && hasSentOtpFor(challenge, otpRequest, now) && <Text style={styles.securityText}>Test code {challenge.testCode}</Text>}
      <AppButton title="Verify & Continue" loading={formState.isSubmitting} disabled={resending || !phoneNumber} onPress={() => handleSubmit(onSubmit)()} />
      <AppButton title={remaining > 0 ? `Resend in ${remaining}s` : "Resend OTP"} variant="ghost" loading={resending} disabled={remaining > 0 || formState.isSubmitting || !phoneNumber} onPress={resend} />
      <AppButton title="Back" variant="ghost" onPress={() => router.back()} />
    </AuthShell>
  );
}

const styles = StyleSheet.create({
  background: {
    flex: 1,
  },
  authPage: {
    flexGrow: 1,
    width: "100%",
    maxWidth: 540,
    alignSelf: "center",
  },
  shell: {
    flex: 1,
    justifyContent: "flex-start",
    padding: 22,
    paddingTop: 70,
    gap: 18,
  },
  authCard: {
    gap: 16,
    backgroundColor: "#FFFFFF",
  },
  brand: {
    color: palette.primary,
    fontSize: 22,
    fontWeight: "900",
    textAlign: "center",
  },
  subtitle: {
    color: palette.text,
    fontSize: 22,
    fontWeight: "800",
    textAlign: "center",
  },
  caption: {
    color: palette.muted,
    textAlign: "center",
    fontWeight: "600",
  },
  prefix: {
    color: palette.primary,
    fontWeight: "800",
    paddingLeft: 14,
  },
  securityText: {
    color: palette.muted,
    textAlign: "center",
    fontSize: 12,
    fontWeight: "700",
  },
  bottomArt: {
    marginHorizontal: 18,
    marginBottom: 10,
  },
  otpBoxes: {
    flexDirection: "row",
    gap: 8,
    justifyContent: "space-between",
    position: "relative",
  },
  otpBox: {
    flex: 1,
    maxWidth: 52,
    height: 52,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: palette.border,
    backgroundColor: palette.mint,
    alignItems: "center",
    justifyContent: "center",
  },
  otpError: {
    borderColor: palette.danger,
  },
  otpDigit: {
    color: palette.text,
    fontSize: 20,
    fontWeight: "900",
  },
  otpInputOverlay: {
    position: "absolute",
    inset: 0,
    opacity: 0.01,
    color: "transparent",
  },
  otpErrorText: {
    color: palette.danger,
    fontSize: 12,
    fontWeight: "600",
  },
  rolePicker: { flexDirection: "row", gap: 8 },
  roleOption: {
    flex: 1, alignItems: "center", padding: 12, borderRadius: 18,
    borderWidth: 1, borderColor: palette.border,
  },
  selectedRole: { backgroundColor: palette.lightGreen, borderColor: palette.primary },
  roleLabel: { color: palette.primary, fontWeight: "800" },
});
