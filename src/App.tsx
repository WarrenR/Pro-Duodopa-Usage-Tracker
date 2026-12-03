/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, {useState, useEffect, useRef} from 'react';
import {Header} from './components/Header';
import {MainTracker} from './components/MainTracker';
import {HistoricReports} from './components/HistoricReports';
import {SettingsPanel} from './components/SettingsPanel';
import {
  RateSettings,
  PumpState,
  LogEvent,
} from './types/produodopa';
import {
  initializeStorageIfNeeded,
  isTestModeActive,
  setTestModeActive,
  loadCurrentSettings,
  saveCurrentSettings,
  loadCurrentPumpState,
  saveCurrentPumpState,
  loadCurrentEvents,
  saveCurrentEvents,
  reconcilePumpState,
  switchMode,
  resetTestScenario,
  resetRealDataToFirstUse,
} from './services/storage';

// Load currently active dataset from localStorage once on startup without overwriting existing data
function loadInitialActiveData(): {
  isTestMode: boolean;
  settings: RateSettings;
  pumpState: PumpState;
  events: LogEvent[];
} {
  const activeTestMode = initializeStorageIfNeeded();
  const activeSettings = loadCurrentSettings(activeTestMode);
  const activePumpState = loadCurrentPumpState(activeTestMode);
  const activeEvents = loadCurrentEvents(activeTestMode);
  return {
    isTestMode: activeTestMode,
    settings: activeSettings,
    pumpState: activePumpState,
    events: activeEvents,
  };
}

export default function App() {
  const [activeTab, setActiveTab] = useState<'main' | 'history' | 'settings'>('main');
  const initialDataRef = useRef<ReturnType<typeof loadInitialActiveData> | null>(null);
  if (initialDataRef.current === null) {
    initialDataRef.current = loadInitialActiveData();
  }

  const [isTestMode, setIsTestMode] = useState<boolean>(initialDataRef.current.isTestMode);
  const [settings, setSettings] = useState<RateSettings>(initialDataRef.current.settings);
  const [pumpState, setPumpState] = useState<PumpState>(initialDataRef.current.pumpState);
  const [events, setEvents] = useState<LogEvent[]>(initialDataRef.current.events);

  // Keep a synchronous ref of the currently active data for unload/background flush
  const activeDataRef = useRef({isTestMode, settings, pumpState, events});
  activeDataRef.current = {isTestMode, settings, pumpState, events};

  // Periodic volume accumulation ticker when pump is running
  useEffect(() => {
    const interval = setInterval(() => {
      setPumpState((prevState) => {
        const reconciled = reconcilePumpState(prevState);
        if (prevState.isRunning) {
          saveCurrentPumpState(reconciled, isTestMode);
        }
        return reconciled;
      });
    }, 5000);

    return () => clearInterval(interval);
  }, [isTestMode]);

  // Flush active data to localStorage on reload/close/background, reconcile on return, and sync across tabs
  useEffect(() => {
    const flushActiveDataToStorage = () => {
      const {isTestMode: mode, pumpState: ps, settings: st, events: evs} = activeDataRef.current;
      const reconciled = reconcilePumpState(ps);
      setTestModeActive(mode);
      saveCurrentPumpState(reconciled, mode);
      saveCurrentSettings(st, mode);
      saveCurrentEvents(evs, mode);
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushActiveDataToStorage();
      } else if (document.visibilityState === 'visible') {
        // Reconcile elapsed time immediately when returning to the app
        setPumpState((prevState) => {
          const reconciled = reconcilePumpState(prevState);
          saveCurrentPumpState(reconciled, activeDataRef.current.isTestMode);
          return reconciled;
        });
      }
    };

    const handleStorageSync = (e: StorageEvent) => {
      if (!e.key || !e.key.startsWith('produodopa_')) return;
      const activeMode = isTestModeActive();
      setIsTestMode(activeMode);
      setSettings(loadCurrentSettings(activeMode));
      setPumpState(loadCurrentPumpState(activeMode));
      setEvents(loadCurrentEvents(activeMode));
    };

    window.addEventListener('beforeunload', flushActiveDataToStorage);
    window.addEventListener('pagehide', flushActiveDataToStorage);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('storage', handleStorageSync);

    return () => {
      window.removeEventListener('beforeunload', flushActiveDataToStorage);
      window.removeEventListener('pagehide', flushActiveDataToStorage);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('storage', handleStorageSync);
    };
  }, []);

  // Mode toggle handler (Real Data vs Test Data)
  const handleToggleTestMode = (enableTest: boolean) => {
    const {pumpState: curPs, events: curEvs, settings: curSt} = activeDataRef.current;
    const switched = switchMode(enableTest, curPs, curEvs, curSt);
    setIsTestMode(enableTest);
    setPumpState(switched.newPumpState);
    setEvents(switched.newEvents);
    setSettings(switched.newSettings);
  };

  // Reset test scenario data handler
  const handleResetTestData = () => {
    const reset = resetTestScenario();
    setPumpState(reset.pumpState);
    setEvents(reset.events);
    setSettings(reset.settings);
  };

  // Reset real data to first-use baseline handler
  const handleResetRealData = () => {
    const reset = resetRealDataToFirstUse();
    setPumpState(reset.pumpState);
    setEvents(reset.events);
    setSettings(reset.settings);
  };

  // Save settings handler
  const handleSaveSettings = (newSettings: RateSettings) => {
    setSettings(newSettings);
    saveCurrentSettings(newSettings, isTestMode);

    // If current level corresponds to low/base/high, reconcile and update current rate
    setPumpState((prevState) => {
      const reconciled = reconcilePumpState(prevState);
      let nextRate = reconciled.currentRate;
      if (reconciled.currentLevel === 'low') nextRate = newSettings.lowRate;
      else if (reconciled.currentLevel === 'base') nextRate = newSettings.baseRate;
      else if (reconciled.currentLevel === 'high') nextRate = newSettings.highRate;
      else return reconciled;

      const updated: PumpState = {...reconciled, currentRate: nextRate};
      saveCurrentPumpState(updated, isTestMode);
      return updated;
    });
  };

  // Save pump state handler
  const handleUpdatePumpState = (newState: PumpState) => {
    setPumpState(newState);
    saveCurrentPumpState(newState, isTestMode);
  };

  // Add event handler
  const handleAddEvent = (event: LogEvent) => {
    setEvents((prev) => {
      const updated = [event, ...prev];
      saveCurrentEvents(updated, isTestMode);
      return updated;
    });
  };

  // Undo extra dose handler
  const handleUndoExtraDose = (eventIdToUndo: string) => {
    const undoEvent: LogEvent = {
      id: `evt_undo_${Date.now()}`,
      timestamp: new Date().toISOString(),
      effectiveTime: new Date().toISOString(),
      type: 'extra_dose_undone',
      details: {
        undoneEventId: eventIdToUndo,
        doseAmount: settings.extraDoseAmount,
      },
    };
    setEvents((prev) => {
      const updated = [undoEvent, ...prev];
      saveCurrentEvents(updated, isTestMode);
      return updated;
    });
  };

  // Import CSV data handler (full state reload from backup)
  const handleImportData = (
    newPumpState: PumpState,
    newSettings: RateSettings,
    newEvents: LogEvent[]
  ) => {
    const reconciled = reconcilePumpState(newPumpState);
    setPumpState(reconciled);
    setSettings(newSettings);
    setEvents(newEvents);
    saveCurrentPumpState(reconciled, isTestMode);
    saveCurrentSettings(newSettings, isTestMode);
    saveCurrentEvents(newEvents, isTestMode);
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col selection:bg-sky-500 selection:text-white">
      {/* Top Bar Header with Test Mode awareness */}
      <Header
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        isRunning={pumpState.isRunning}
        isTestMode={isTestMode}
        onExitTestMode={() => handleToggleTestMode(false)}
      />

      {/* Main Content Area */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-6 pb-20">
        {activeTab === 'main' && (
          <MainTracker
            settings={settings}
            pumpState={pumpState}
            events={events}
            onUpdatePumpState={handleUpdatePumpState}
            onAddEvent={handleAddEvent}
            onUndoExtraDose={handleUndoExtraDose}
          />
        )}

        {activeTab === 'history' && (
          <HistoricReports
            settings={settings}
            pumpState={pumpState}
            events={events}
            onImportData={handleImportData}
          />
        )}

        {activeTab === 'settings' && (
          <SettingsPanel
            settings={settings}
            isTestMode={isTestMode}
            onSaveSettings={handleSaveSettings}
            onToggleTestMode={handleToggleTestMode}
            onResetTestData={handleResetTestData}
            onResetRealData={handleResetRealData}
          />
        )}
      </main>

      {/* Footnote / Disclaimer */}
      <footer className="border-t border-slate-200 dark:border-slate-800/80 py-4 text-center text-xs text-slate-500 dark:text-slate-400">
        <div className="max-w-6xl mx-auto px-4 flex flex-col sm:flex-row items-center justify-between gap-2">
          <span>
            Pro-Duodopa (Fos-levodopa / Fos-Carbidopa) Continuous Infusion Tracker
          </span>
          <span className="font-mono text-[11px] tabular-nums">
            {isTestMode ? 'Simulated Test Mode Active' : 'Offline Local Storage Active'} · 24h Clinical Clock
          </span>
        </div>
      </footer>
    </div>
  );
}
