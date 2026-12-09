-- Umbauplan Phase 2 (08.12.2026), Teil 1: neuer Status „reserviert".
-- Eigene Migration, weil ein neuer Enum-Wert erst nach dem Commit benutzt
-- werden darf. Die alten Status (neu, angebot_erstellt, bestaetigt, abgelehnt)
-- bleiben für das Archiv bestehen, werden von der neuen Strecke aber nicht
-- mehr gesetzt. „angezahlt" heißt in der Oberfläche „Gebucht".
alter type buchung_status add value if not exists 'reserviert' before 'angezahlt';
