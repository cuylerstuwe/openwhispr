import { useEffect, useState } from "react";
import type { HeadsetButtonState } from "../../types/electron";
import { Button } from "../ui/button";

export default function HeadsetButtonSettings() {
  const [state, setState] = useState<HeadsetButtonState>();
  const [error, setError] = useState("");
  const api = window.electronAPI;

  useEffect(() => {
    let current = true;
    let updated = false;
    const unsubscribe = api.onHeadsetButtonChanged((next) => {
      updated = true;
      setState(next);
      setError("");
    });
    api
      .headsetButtonAction("status")
      .then((next) => {
        if (current && !updated) setState(next);
      })
      .catch(() => {
        if (current) setError("Could not read the headset setting.");
      });
    return () => {
      current = false;
      unsubscribe();
    };
  }, [api]);

  const act = (action: "learn" | "cancel" | "use" | "clear") => {
    setError("");
    void api
      .headsetButtonAction(action)
      .catch(() => setError("Could not change the headset setting."));
  };
  const learning = state && ["listening", "repeat", "confirm"].includes(state.phase);
  let hint = state?.bound
    ? state.bound + " · Press once to start dictation and again to finish."
    : "Use a media or call button to start and finish dictation.";
  if (state?.phase === "listening") hint = "Press and release the headset button you want to use.";
  if (state?.phase === "repeat") hint = state.candidate + " detected. Press it once more.";
  if (state?.phase === "confirm")
    hint =
      state.candidate +
      (state.candidate === "Unlabelled headset call-control pulse"
        ? " detected twice. Other call events from this headset can send the same signal."
        : " detected twice.");
  return (
    <div className="space-y-2">
      <div className="text-sm font-medium">Headset button</div>
      <div aria-live="polite" className="text-xs text-muted-foreground">
        {error || state?.notice || hint}
      </div>
      <div className="flex flex-wrap gap-2">
        {learning ? (
          <>
            {state.phase === "confirm" && (
              <Button size="sm" onClick={() => act("use")}>
                Use this button
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={() => act("cancel")}>
              Cancel
            </Button>
          </>
        ) : (
          <>
            <Button
              size="sm"
              variant="outline"
              disabled={!state || state.phase === "saving"}
              onClick={() => act("learn")}
            >
              Learn headset button
            </Button>
            {state?.bound && (
              <Button
                size="sm"
                variant="ghost"
                disabled={state.phase === "saving"}
                onClick={() => act("clear")}
              >
                Forget button
              </Button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
