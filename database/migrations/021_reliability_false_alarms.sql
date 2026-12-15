-- Migration 021: reliability_false_alarms
-- Applied once, in order, by: npm run db:migrate
-- Plain MySQL. Add tables/columns here; never edit this file after it has been applied.

-- <Jun Kai start>
-- 021: an episode closed as a false alarm is counted in its own column (backend/features/aiops/reliability.js), not
-- as a fault or a warning. NULL when the incidents of the day were no longer all kept, like faults_opened.
ALTER TABLE reliability_daily
  ADD COLUMN false_alarms INT UNSIGNED NULL AFTER warnings_opened;

-- Days stored before this migration counted their false alarms as faults or warnings. Every episode a stored day
-- counted was written to reliability_episodes in the same pass, so the false alarms are moved out of those counts here.
-- An episode that was a false alarm when its day was counted had no time to detect or recover, so the time columns stay
-- as they are. A verdict set after the day was counted cannot be taken out of them here, because the episode row has
-- lost those times since.
UPDATE reliability_daily SET false_alarms = 0 WHERE faults_opened IS NOT NULL;

UPDATE reliability_daily d
  JOIN (
    SELECT day, rules_version,
      SUM(false_alarm = 1) AS alarms,
      SUM(false_alarm = 1 AND fault = 1) AS alarm_faults,
      SUM(false_alarm = 1 AND fault = 0) AS alarm_warnings
    FROM reliability_episodes
    GROUP BY day, rules_version
  ) e ON e.day = d.day AND e.rules_version = d.rules_version
  SET d.false_alarms = e.alarms,
    d.faults_opened = GREATEST(CAST(d.faults_opened AS SIGNED) - e.alarm_faults, 0),
    d.warnings_opened = GREATEST(CAST(d.warnings_opened AS SIGNED) - e.alarm_warnings, 0)
  WHERE d.faults_opened IS NOT NULL AND e.alarms > 0;
-- <Jun Kai end>
