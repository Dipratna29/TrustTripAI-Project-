import React, { createContext, ReactNode, useCallback, useContext, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import SignInJourney, { JourneyPhase } from "../components/auth/SignInJourney";

/**
 * Shows the sign-in journey animation above every screen, so it can keep playing while the
 * navigator swaps the signed-out screens for the signed-in ones, and finish with the success
 * checkmark on top of the already-loaded Home screen.
 *
 *   begin()   - user tapped Sign In and the form is valid
 *   succeed() - the request succeeded: checkmark + welcome, then the overlay fades away
 *   fail()    - the request failed: the overlay fades out; resolves when the login form is visible again
 */
type Ctx = {
  begin: () => void;
  succeed: () => void;
  fail: () => Promise<void>;
  active: boolean;
};

const SignInTransitionContext = createContext<Ctx>({
  begin: () => {},
  succeed: () => {},
  fail: async () => {},
  active: false,
});

export function SignInTransitionProvider({ children }: { children: ReactNode }) {
  const [phase, setPhase] = useState<JourneyPhase | null>(null);
  const [runId, setRunId] = useState(0);
  const failResolvers = useRef<(() => void)[]>([]);

  const begin = useCallback(() => {
    setRunId((n) => n + 1);
    setPhase("loading");
  }, []);
  const succeed = useCallback(() => setPhase((p) => (p ? "success" : p)), []);
  const fail = useCallback(
    () =>
      new Promise<void>((resolve) => {
        failResolvers.current.push(resolve);
        setPhase((p) => {
          if (!p) {
            resolve();
            return p;
          }
          return "failure";
        });
      }),
    []
  );
  const finished = useCallback(() => {
    setPhase(null);
    failResolvers.current.forEach((r) => r());
    failResolvers.current = [];
  }, []);

  const value = useMemo(() => ({ begin, succeed, fail, active: phase !== null }), [begin, succeed, fail, phase]);

  return (
    <SignInTransitionContext.Provider value={value}>
      <View style={styles.fill}>
        {children}
        {phase ? <SignInJourney key={runId} phase={phase} onFinished={finished} /> : null}
      </View>
    </SignInTransitionContext.Provider>
  );
}

export const useSignInTransition = () => useContext(SignInTransitionContext);

const styles = StyleSheet.create({ fill: { flex: 1 } });
