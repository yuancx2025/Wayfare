import React, { act } from "react";
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Alert, Platform, Text } from "react-native";
import { create, type ReactTestRenderer } from "react-test-renderer";
import Overview from "../../../app/trip/[id]/index";
import { TripCard } from "@/components/trip";
import { classifyTrip, statusLabel } from "@/domain/logic/tripHistory";
import { sampleTrip, summarize } from "@/lib/api/local";
import { calendarStatus, removeTripFromCalendar } from "@/lib/calendar";
import { cancelTripReminder } from "@/lib/tripReminders";
import type { useStore } from "@/state/store";

jest.mock("react-native/Libraries/Components/Pressable/Pressable", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  return { default: (props: object) => React.createElement("Pressable", props) };
});
jest.mock("@/state/store", () => ({ useStore: () => mockStore, useTrip: () => ({ trip: mockTrip }) }));
jest.mock("@/lib/api", () => ({ useApi: () => ({ imageUrl: (src: string) => src }) }));
jest.mock("@/auth/session", () => ({ useAuthSession: () => ({ mode: "guest", userId: null }) }));
jest.mock("expo", () => {
  const expo = jest.requireActual<typeof import("expo")>("expo");
  return {
    ...expo,
    isRunningInExpoGo: () => true,
    requireOptionalNativeModule: (name: string) =>
      name === "ExpoCalendar" ? (mockNativeCalendarAvailable ? {} : null) : expo.requireOptionalNativeModule(name),
  };
});
jest.mock("expo-calendar/legacy", () => {
  throw new Error("Opening Trip options should not load the native calendar library");
});
jest.mock("@/lib/calendar", () => ({
  ...jest.requireActual<typeof import("@/lib/calendar")>("@/lib/calendar"),
  calendarStatus: jest.fn(),
  removeTripFromCalendar: jest.fn(),
}));
jest.mock("@/components/Icon", () => ({ Icon: () => null }));
jest.mock("@/components/ui", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  return {
    Button: () => null,
    SectionHeading: () => null,
    BottomSheet: ({ children, ...props }: { open: boolean; title: string; onDismiss?: () => void; children: React.ReactNode }) =>
      React.createElement("BottomSheet", props, props.open ? children : null),
  };
});
jest.mock("expo-image", () => ({ Image: () => null }));
jest.mock("expo-linear-gradient", () => ({ LinearGradient: () => null }));
jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));
jest.mock("expo-router", () => ({ useLocalSearchParams: () => ({ id: mockTrip.id }), useRouter: () => mockRouter }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) }));
jest.mock("@/state/tripSession", () => ({ useTripSession: () => ({ bind: jest.fn() }) }));
jest.mock("@/lib/useToday", () => ({ useToday: () => mockTrip.startDate }));
jest.mock("@/components/TripMap", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/TripReminder", () => ({ TripReminder: () => null }));
jest.mock("@/lib/tripReminders", () => ({ cancelTripReminder: jest.fn() }));

const trip = sampleTrip();
const mockRouter = { dismissAll: jest.fn() };
let mockTrip = trip;
let mockNativeCalendarAvailable = true;
let mockStore: Pick<ReturnType<typeof useStore>, "tripMetadataPending" | "setTripVisited" | "showToast" | "deleteTrip">;
let queryClient: QueryClient;
let screen: ReactTestRenderer | undefined;
const action = () => screen!.root.find((node) => String(node.type) === "Pressable" && /^(Mark .* as visited|Remove visited status for )/.test(node.props.accessibilityLabel ?? ""));
const sheet = (title: string) => screen!.root.find((node) => String(node.type) === "BottomSheet" && node.props.title === title);
const menu = () => sheet("Trip options");
const menuOpen = () => menu().props.open;
const menuAction = (label: string) => menu().findAll((node) => String(node.type) === "Pressable")
  .find((node) => node.findAllByType(Text).some((text) => text.props.children === label));
async function mount(visited = false) {
  mockTrip = { ...trip, visited };
  await act(async () => {
    screen = create(React.createElement(QueryClientProvider, { client: queryClient }, React.createElement(Overview)));
  });
  await act(async () => { await queryClient.refetchQueries(); });
  await act(async () => screen!.root.find((node) => String(node.type) === "Pressable" && node.props.accessibilityLabel === "Trip options").props.onPress());
  expect(menuOpen()).toBe(true);
}
beforeEach(() => {
  jest.clearAllMocks();
  jest.replaceProperty(Platform, "OS", "ios");
  mockNativeCalendarAvailable = true;
  mockStore = {
    tripMetadataPending: {},
    setTripVisited: jest.fn<ReturnType<typeof useStore>["setTripVisited"]>().mockResolvedValue(undefined),
    deleteTrip: jest.fn<ReturnType<typeof useStore>["deleteTrip"]>().mockResolvedValue(undefined),
    showToast: jest.fn(),
  };
  jest.mocked(calendarStatus).mockResolvedValue("none");
  jest.mocked(cancelTripReminder).mockResolvedValue(undefined);
  jest.mocked(removeTripFromCalendar).mockResolvedValue(1);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
});
afterEach(async () => {
  if (screen) await act(async () => screen!.unmount());
  screen = undefined;
  queryClient.clear();
  jest.restoreAllMocks();
});

test.each([false, true])("the explicit visited action persists the opposite status: %s", async (visited) => {
  await mount(visited);
  expect(action().props.accessibilityState.selected).toBe(visited);
  await act(async () => { await action().props.onPress(); });
  expect(mockStore.setTripVisited).toHaveBeenCalledWith(trip.id, !visited);
  expect(menuOpen()).toBe(false);
});

test("failure keeps the action open for retry and never reports success", async () => {
  jest.mocked(mockStore.setTripVisited).mockRejectedValueOnce(new Error("Offline"));
  await mount();
  await act(async () => { await action().props.onPress(); });
  expect(menuOpen()).toBe(true);
  expect(mockStore.showToast).toHaveBeenCalledWith("Couldn't save visited status. Try again.");
  await act(async () => { await action().props.onPress(); });
  expect(menuOpen()).toBe(false);
});

test("pending favorite or visit writes disable the shared metadata action", async () => {
  mockStore.tripMetadataPending[trip.id] = true;
  await mount();
  expect(action().props.accessibilityState).toMatchObject({ disabled: true, busy: true });
  await act(async () => { await action().props.onPress(); });
  expect(mockStore.setTripVisited).not.toHaveBeenCalled();
});

test("repeated presses wait for confirmed persistence before closing", async () => {
  let resolve!: () => void;
  jest.mocked(mockStore.setTripVisited).mockReturnValueOnce(new Promise<void>((yes) => { resolve = yes; }));
  await mount();
  await act(async () => { action().props.onPress(); action().props.onPress(); });
  expect(mockStore.setTripVisited).toHaveBeenCalledTimes(1);
  expect(menuOpen()).toBe(true);
  await act(async () => resolve());
  expect(menuOpen()).toBe(false);
});

test("Expo Go offers visited status, calendar export and delete together when the calendar is available", async () => {
  await mount();
  const rows = menu().findAllByType(Text).map((node) => node.props.children);
  expect(rows).toEqual(expect.arrayContaining(["Mark as visited", "View map", "Add to calendar", "Delete trip"]));
});

test("visited is displayed separately without changing the trip's date classification", async () => {
  const summary = { ...summarize(trip), startDate: "2099-01-01", endDate: "2099-01-03", visited: true };
  expect(classifyTrip(summary, "2026-11-03")).toBe("upcoming");
  await act(async () => { screen = create(React.createElement(TripCard, { trip: summary, today: "2026-11-03", onPress: jest.fn() })); });
  expect(JSON.stringify(screen!.toJSON())).toContain("Visited");
  expect(JSON.stringify(screen!.toJSON())).toContain(statusLabel(summary, "2026-11-03"));
});

test("the iOS trip menu shows both features and waits for dismissal before opening the calendar sheet", async () => {
  await mount();
  expect(action()).toBeDefined();
  await act(async () => menuAction("Add to calendar")!.props.onPress());
  expect(menuOpen()).toBe(false);
  expect(sheet("Add to calendar").props.open).toBe(false);
  await act(async () => menu().props.onDismiss());
  expect(sheet("Add to calendar").props.open).toBe(true);
});

test("without the native calendar module the other trip actions stay available", async () => {
  mockNativeCalendarAvailable = false;
  await mount();
  expect(action()).toBeDefined();
  expect(menuAction("Delete trip")?.props.disabled).toBe(false);
  expect(menuAction("Add to calendar")).toBeUndefined();
  expect(calendarStatus).not.toHaveBeenCalled();
});

test.each([false, true])("trip deletion cleans up reminders and selected calendar events only after success: %s", async (succeeds) => {
  jest.mocked(calendarStatus).mockResolvedValue("synced");
  if (!succeeds) jest.mocked(mockStore.deleteTrip).mockRejectedValueOnce(new Error("Offline"));
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  await mount();
  await act(async () => menuAction("Delete trip")!.props.onPress());
  await act(async () => menu().props.onDismiss());
  const removeWithEvents = alert.mock.calls[0]?.[2]?.find(({ text }) => text === "Delete events too");
  expect(removeWithEvents).toBeDefined();
  await act(async () => removeWithEvents?.onPress?.());
  expect(mockStore.deleteTrip).toHaveBeenCalledWith(trip.id);
  if (succeeds) {
    expect(cancelTripReminder).toHaveBeenCalledWith(trip.id);
    expect(removeTripFromCalendar).toHaveBeenCalledWith(trip.id, "guest");
  } else {
    expect(cancelTripReminder).not.toHaveBeenCalled();
    expect(removeTripFromCalendar).not.toHaveBeenCalled();
    expect(mockStore.showToast).toHaveBeenCalledWith("Offline");
  }
});
