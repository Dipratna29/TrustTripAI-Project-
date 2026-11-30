import React, { useMemo, useRef, useState } from "react";
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  FlatList,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  ActivityIndicator,
} from "react-native";
import { useNavigation } from "@react-navigation/native";
import CosmicBackground from "../components/common/CosmicBackground";
import ScreenHeader from "../components/common/ScreenHeader";
import AppIcon from "../components/common/AppIcon";
import RichText from "../components/common/RichText";
import { useAuth } from "../context/AuthContext";
import { useLocationContext } from "../context/LocationContext";
import { clearConversation, sendChatMessage } from "../services/aiService";
import { planTrip, TripRequest } from "../services/tripService";
import { getFriendlyErrorMessage } from "../utils/apiError";
import { colors, typography, radius, spacing } from "../theme";

type Message = {
  id: string;
  text: string;
  sender: "user" | "bot";
  time: string;
  error?: boolean;
  retryText?: string;
  trip?: TripRequest | null;
};

const getTime = () => new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

const SUGGESTIONS = [
  "Plan a 3-day trip to Goa",
  "How do I send an SOS?",
  "What does the Safety Map show?",
  "Weekend trip near me",
  "How to avoid taxi scams?",
  "Packing list for Manali in December",
  "Status of my complaints",
];

const newConversationId = () => `chat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

export default function ChatBotScreen() {
  const navigation = useNavigation<any>();
  const { user } = useAuth();
  const { activeLocation } = useLocationContext();
  const firstName = (user?.name || "").split(" ")[0];
  const greeting = useMemo<Message>(
    () => ({
      id: "hello",
      sender: "bot",
      time: getTime(),
      text:
        `Hi${firstName ? ` ${firstName}` : ""}! I'm **TrustTrip AI**. I can:\n` +
        "- **Plan your trip** with the route and places to visit on the way\n" +
        "- Explain any TrustTrip feature (SOS, Safety Map, guides, translator...)\n" +
        "- Answer travel questions: food, culture, budgets, packing, transport\n" +
        "- Help you stay safe and avoid scams\n\nWhat would you like to do?",
    }),
    [firstName]
  );
  const [message, setMessage] = useState("");
  const [chat, setChat] = useState<Message[]>([greeting]);
  const [isTyping, setIsTyping] = useState(false);
  const [creatingFor, setCreatingFor] = useState<string | null>(null);
  const [tripError, setTripError] = useState<Record<string, string>>({});
  const conversationId = useRef(newConversationId());
  const flatListRef = useRef<FlatList>(null);

  const location = activeLocation ? { latitude: activeLocation.latitude, longitude: activeLocation.longitude } : null;

  const sendMessage = async (textToSend?: string) => {
    const txt = (textToSend ?? message).trim();
    if (!txt || isTyping) return;
    setChat((prev) => [...prev, { id: `${Date.now()}`, text: txt, sender: "user", time: getTime() }]);
    setMessage("");
    setIsTyping(true);
    const res = await sendChatMessage({
      message: txt,
      conversation_id: conversationId.current,
      location,
      user_name: user?.name,
    });
    setIsTyping(false);
    setChat((prev) => [
      ...prev,
      res.success
        ? { id: `${Date.now()}_bot`, text: res.message, sender: "bot", time: getTime(), trip: res.trip_request || null }
        : {
            id: `${Date.now()}_err`,
            text: res.message || "TrustTrip AI is unavailable right now.",
            sender: "bot",
            time: getTime(),
            error: true,
            retryText: txt,
          },
    ]);
  };

  const clearChat = () => {
    const old = conversationId.current;
    conversationId.current = newConversationId();
    setChat([{ ...greeting, time: getTime() }]);
    setTripError({});
    clearConversation(old).catch(() => {});
  };

  const createTrip = async (msg: Message) => {
    if (!msg.trip || creatingFor) return;
    setCreatingFor(msg.id);
    setTripError((e) => ({ ...e, [msg.id]: "" }));
    try {
      const trip = await planTrip(
        msg.trip,
        activeLocation
          ? { latitude: activeLocation.latitude, longitude: activeLocation.longitude, name: activeLocation.name }
          : null
      );
      navigation.navigate("TripDetail", { id: trip.id });
    } catch (err: any) {
      setTripError((e) => ({ ...e, [msg.id]: getFriendlyErrorMessage(err, "Couldn't create the trip. Try again.") }));
    } finally {
      setCreatingFor(null);
    }
  };

  return (
    <CosmicBackground>
      <ScreenHeader
        title="TrustTrip AI"
        subtitle="Trip planning, app help & safety"
        showBack
        onBack={() => navigation.goBack()}
        rightAction={
          <TouchableOpacity onPress={clearChat} accessibilityLabel="Start a new chat" style={styles.clearBtn}>
            <AppIcon name="refresh" size={14} color={colors.primary} />
            <Text style={styles.onlineText}>NEW CHAT</Text>
          </TouchableOpacity>
        }
      />

      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        keyboardVerticalOffset={Platform.OS === "ios" ? 80 : 0}
      >
        <FlatList
          ref={flatListRef}
          data={chat}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.chatList}
          showsVerticalScrollIndicator={false}
          onContentSizeChange={() => flatListRef.current?.scrollToEnd({ animated: true })}
          renderItem={({ item }) => {
            const isUser = item.sender === "user";
            return (
              <View style={[styles.messageRow, isUser ? styles.messageRowUser : styles.messageRowBot]}>
                {!isUser && (
                  <View style={styles.botIconWrap}>
                    <AppIcon name="sparkles" size={16} color={colors.primary} />
                  </View>
                )}
                <View style={[styles.bubble, isUser ? styles.userBubble : styles.botBubble, item.error && styles.errorBubble]}>
                  {isUser ? (
                    <Text style={[styles.bubbleText, styles.userBubbleText]}>{item.text}</Text>
                  ) : (
                    <RichText text={item.text} style={styles.bubbleText} />
                  )}
                  {item.error && item.retryText ? (
                    <TouchableOpacity onPress={() => sendMessage(item.retryText)} style={styles.retry} accessibilityRole="button">
                      <AppIcon name="refresh" size={13} color={colors.danger} />
                      <Text style={styles.retryText}>Try again</Text>
                    </TouchableOpacity>
                  ) : null}
                  {item.trip ? (
                    <View style={styles.tripCard}>
                      <View style={styles.tripHead}>
                        <AppIcon name="map" size={18} color={colors.primary} />
                        <View style={{ flex: 1 }}>
                          <Text style={styles.tripTitle}>Your Trip: {item.trip.destination}</Text>
                          <Text style={styles.tripSub}>
                            {item.trip.origin ? `From ${item.trip.origin}` : "From your location"} · {item.trip.days} day
                            {item.trip.days === 1 ? "" : "s"}
                          </Text>
                        </View>
                      </View>
                      {item.trip.route_preview ? (
                        <Text style={styles.tripRoute}>
                          By road: about {Math.round(item.trip.route_preview.distance_km)} km · {item.trip.route_preview.duration_h} h driving
                        </Text>
                      ) : null}
                      <Text style={styles.tripHint}>See the route on a map with tourist places on the way and a day-by-day plan.</Text>
                      {tripError[item.id] ? <Text style={styles.tripErr}>{tripError[item.id]}</Text> : null}
                      <View style={styles.tripActions}>
                        <TouchableOpacity
                          style={styles.tripPrimary}
                          onPress={() => createTrip(item)}
                          disabled={!!creatingFor}
                          accessibilityRole="button"
                          accessibilityLabel="Create Your Trip"
                        >
                          {creatingFor === item.id ? (
                            <ActivityIndicator size="small" color="#FFFFFF" />
                          ) : (
                            <AppIcon name="navigate" size={14} color="#FFFFFF" />
                          )}
                          <Text style={styles.tripPrimaryText}>{creatingFor === item.id ? "Planning route..." : "Create Your Trip"}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={styles.tripSecondary}
                          disabled={!!creatingFor}
                          onPress={() => navigation.navigate("PlanTrip", { prefill: item.trip })}
                          accessibilityRole="button"
                        >
                          <Text style={styles.tripSecondaryText}>Edit details</Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                  ) : null}
                  <Text style={[styles.timeText, isUser && styles.userTime]}>{item.time}</Text>
                </View>
              </View>
            );
          }}
        />

        {isTyping && (
          <View style={styles.typingRow}>
            <ActivityIndicator size="small" color={colors.primary} />
            <Text style={styles.typingText}>TrustTrip AI is thinking...</Text>
          </View>
        )}

        <View style={styles.suggestionsContainer}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.suggestionsScroll}>
            {SUGGESTIONS.map((sugg) => (
              <TouchableOpacity
                key={sugg}
                style={styles.suggestionChip}
                onPress={() => sendMessage(sugg)}
                activeOpacity={0.7}
                disabled={isTyping}
              >
                <Text style={styles.suggestionText}>{sugg}</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
        </View>

        <View style={styles.inputContainer}>
          <TextInput
            style={styles.textInput}
            placeholder="Ask anything, or plan a trip..."
            placeholderTextColor={colors.textMuted}
            value={message}
            onChangeText={setMessage}
            onSubmitEditing={() => sendMessage()}
            multiline
            maxLength={2000}
          />
          <TouchableOpacity
            style={[styles.sendBtn, (!message.trim() || isTyping) && styles.sendBtnDisabled]}
            onPress={() => sendMessage()}
            disabled={!message.trim() || isTyping}
            activeOpacity={0.8}
            accessibilityLabel="Send"
          >
            <AppIcon name="send" size={16} color={colors.white} />
          </TouchableOpacity>
        </View>
      </KeyboardAvoidingView>
    </CosmicBackground>
  );
}

const styles = StyleSheet.create({
  clearBtn: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: `${colors.primary}18`,
    paddingVertical: 5,
    paddingHorizontal: 9,
    borderRadius: radius.pill,
    gap: 4,
  },
  onlineText: { fontSize: 10, fontWeight: "800", color: colors.primary, letterSpacing: 0.5 },
  chatList: { paddingHorizontal: spacing.screenPadding, paddingTop: 12, paddingBottom: 16 },
  messageRow: { flexDirection: "row", marginBottom: 14, alignItems: "flex-end" },
  messageRowUser: { justifyContent: "flex-end" },
  messageRowBot: { justifyContent: "flex-start" },
  botIconWrap: {
    width: 32,
    height: 32,
    borderRadius: 10,
    backgroundColor: colors.surfaceElevated,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 8,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
  },
  bubble: { maxWidth: "86%", paddingHorizontal: 16, paddingVertical: 12, borderRadius: radius.card },
  userBubble: { backgroundColor: "#6957F5", borderBottomRightRadius: 4 },
  botBubble: {
    backgroundColor: "rgba(255, 255, 255, 0.96)",
    borderBottomLeftRadius: 4,
    borderWidth: 1,
    borderColor: "#E7E5F6",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 4,
    elevation: 2,
  },
  errorBubble: { borderColor: "#FECACA", backgroundColor: "#FEF2F2" },
  bubbleText: { ...typography.body, fontSize: 14, color: "#17172B", lineHeight: 20 },
  userBubbleText: { color: "#FFFFFF" },
  timeText: { fontSize: 10, color: "#85859E", marginTop: 4, textAlign: "right" },
  userTime: { color: "rgba(255,255,255,0.8)" },
  retry: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 8 },
  retryText: { color: colors.danger, fontWeight: "700", fontSize: 12 },
  tripCard: { marginTop: 10, padding: 12, borderRadius: 14, backgroundColor: "#EFEDFF", borderWidth: 1, borderColor: "#D9D4FF" },
  tripHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  tripTitle: { fontSize: 14, fontWeight: "800", color: "#3F35A8" },
  tripSub: { fontSize: 12, color: "#5145CD", marginTop: 1 },
  tripRoute: { fontSize: 13, color: "#3F35A8", fontWeight: "800", marginTop: 6 },
  tripHint: { fontSize: 12, color: "#3F35A8", marginTop: 6 },
  tripErr: { fontSize: 12, color: colors.danger, marginTop: 6 },
  tripActions: { flexDirection: "row", gap: 8, marginTop: 10, alignItems: "center", flexWrap: "wrap" },
  tripPrimary: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: colors.primary,
    paddingVertical: 9,
    paddingHorizontal: 12,
    borderRadius: 10,
  },
  tripPrimaryText: { color: "#FFFFFF", fontWeight: "800", fontSize: 13 },
  tripSecondary: { paddingVertical: 9, paddingHorizontal: 10 },
  tripSecondaryText: { color: "#5145CD", fontWeight: "700", fontSize: 13 },
  typingRow: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: spacing.screenPadding, paddingBottom: 8 },
  typingText: { ...typography.caption, color: colors.primary, fontSize: 11 },
  suggestionsContainer: { paddingVertical: 6, borderTopWidth: 1, borderTopColor: colors.border },
  suggestionsScroll: { paddingHorizontal: spacing.screenPadding, gap: 8 },
  suggestionChip: {
    backgroundColor: colors.surface,
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
  },
  suggestionText: { ...typography.caption, color: colors.textSecondary, fontSize: 11 },
  inputContainer: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: spacing.screenPadding,
    paddingVertical: 10,
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    gap: 10,
  },
  textInput: {
    flex: 1,
    backgroundColor: colors.lightBackground,
    borderRadius: radius.pill,
    paddingHorizontal: 16,
    paddingVertical: 10,
    color: colors.textPrimary,
    fontSize: 14,
    maxHeight: 110,
    borderWidth: 1,
    borderColor: colors.border,
  },
  sendBtn: { width: 42, height: 42, borderRadius: 21, backgroundColor: colors.primary, alignItems: "center", justifyContent: "center" },
  sendBtnDisabled: { opacity: 0.4 },
});
