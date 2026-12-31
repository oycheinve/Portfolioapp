// Moduły tymczasowo wstrzymane – kod zostaje, ale nic nie działa: brak w menu, adres #/… prowadzi na Pulpit,
// bez zapytań w tle (aplikacja) i bez kroków w cronie (serwer, 0 tokenów AI). Ponowne włączenie: false.
export const PLANNER_PAUSED = true; // Planer Tygodnia
export const COACH_PAUSED = true; // Osobisty Trener (raporty, alarmy, przypomnienia z kalendarza, wnioski AI w Budżecie)
export const PAUSED_MODULES = [...(PLANNER_PAUSED ? ['planner'] : []), ...(COACH_PAUSED ? ['coach'] : [])];
