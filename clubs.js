'use strict';

const CLUBS = [
  // PREMIER LEAGUE
  { code: 'MCI', name: 'MANCHESTER CITY', shortName: 'Man City', league: 'Premier League', emojiId: '1582471869481754692', color: '#6CABDD' },
  { code: 'MUN', name: 'MANCHESTER UNITED', shortName: 'Man United', league: 'Premier League', emojiId: '1582471864247394334', color: '#DA291C' },
  { code: 'LIV', name: 'LIVERPOOL', shortName: 'Liverpool', league: 'Premier League', emojiId: '1582471904835403988', color: '#C8102E' },
  { code: 'CHE', name: 'CHELSEA', shortName: 'Chelsea', league: 'Premier League', emojiId: '1582471866767904878', color: '#034694' },
  { code: 'ARS', name: 'ARSENAL', shortName: 'Arsenal', league: 'Premier League', emojiId: '1582471881158565929', color: '#EF0107' },
  { code: 'TOTT', name: 'TOTTENHAM', shortName: 'Tottenham', league: 'Premier League', emojiId: '1582471890642014329', color: '#132257' },
  { code: 'AST', name: 'ASTON VILLA', shortName: 'Aston Villa', league: 'Premier League', emojiId: '1582471878377742457', color: '#670E36' },
  { code: 'NOTT', name: 'NOTTINGHAM FOREST', shortName: 'Nott. Forest', league: 'Premier League', emojiId: '1582472467342164149', color: '#DD0000' },

  // LA LIGA
  { code: 'RMA', name: 'REAL MADRID', shortName: 'Real Madrid', league: 'La Liga', emojiId: '1582471050166538431', color: '#FFFFFF' },
  { code: 'BAR', name: 'BARCELONA', shortName: 'Barcelona', league: 'La Liga', emojiId: '1582470995879665914', color: '#A50044' },
  { code: 'ATM', name: 'ATLÉTICO MADRID', shortName: 'Atlético Madrid', league: 'La Liga', emojiId: '1582474932011663502', color: '#CB3524' },
  { code: 'SEV', name: 'SEVILLA', shortName: 'Sevilla', league: 'La Liga', emojiId: '1582473221234491484', color: '#D40026' },
  { code: 'CVF', name: 'VILLARREAL', shortName: 'Villarreal', league: 'La Liga', emojiId: '1582473223889747968', color: '#FFE114' },
  { code: 'RSO', name: 'REAL SOCIEDAD', shortName: 'Real Sociedad', league: 'La Liga', emojiId: '1582473215442296964', color: '#0067B1' },
  { code: 'RBT', name: 'REAL BETIS', shortName: 'Real Betis', league: 'La Liga', emojiId: '1582473217631592568', color: '#00954C' },
  { code: 'ATH', name: 'ATHLETIC CLUB', shortName: 'Athletic Club', league: 'La Liga', emojiId: '1582473219435401327', color: '#EE2523' },

  // SERIE A TIM
  { code: 'MIL', name: 'MILAN', shortName: 'Milan', league: 'Serie A TIM', emojiId: '1582471020957138996', color: '#FB090B' },
  { code: 'INT', name: 'INTER', shortName: 'Inter', league: 'Serie A TIM', emojiId: '1582444957015351476', color: '#010E80' },
  { code: 'COMO', name: 'COMO', shortName: 'Como', league: 'Serie A TIM', emojiId: '1582474934523793459', color: '#0047AB' },
  { code: 'NAP', name: 'NAPOLI', shortName: 'Napoli', league: 'Serie A TIM', emojiId: '1582474943432495195', color: '#0080C8' },
  { code: 'JUV', name: 'JUVENTUS', shortName: 'Juventus', league: 'Serie A TIM', emojiId: '1582474925816684734', color: '#FFFFFF' },
  { code: 'LAZ', name: 'LAZIO', shortName: 'Lazio', league: 'Serie A TIM', emojiId: '1582474928786116842', color: '#87D8F7' },
  { code: 'ROM', name: 'ROMA', shortName: 'Roma', league: 'Serie A TIM', emojiId: '1582474945328578642', color: '#8E1F2F' },
  { code: 'FIO', name: 'FIORENTINA', shortName: 'Fiorentina', league: 'Serie A TIM', emojiId: '1582471078822019072', color: '#4F2E83' },

  // LIGUE 1
  { code: 'PSG', name: 'PSG', shortName: 'PSG', league: 'Ligue 1', emojiId: '1582470974044110909', color: '#004170' },
  { code: 'LYON', name: 'LYON', shortName: 'Lyon', league: 'Ligue 1', emojiId: '1582477145366724820', color: '#DA001A' },
  { code: 'OLM', name: 'MARSEILLE', shortName: 'Marseille', league: 'Ligue 1', emojiId: '1582477301914804264', color: '#2FAEE0' },
  { code: 'NICE', name: 'NICE', shortName: 'Nice', league: 'Ligue 1', emojiId: '1582476960066707518', color: '#ED1C24' },
  { code: 'PFC', name: 'PARIS FC', shortName: 'Paris FC', league: 'Ligue 1', emojiId: '1582477219421487294', color: '#0033A0' },
  { code: 'LENS', name: 'LENS', shortName: 'Lens', league: 'Ligue 1', emojiId: '1582477003632803870', color: '#EC1C24' },
  { code: 'MON', name: 'MONACO', shortName: 'Monaco', league: 'Ligue 1', emojiId: '1582477178413514882', color: '#E51B22' },
  { code: 'LILLE', name: 'LILLE', shortName: 'Lille', league: 'Ligue 1', emojiId: '1582477090668941585', color: '#E01E13' },
];

module.exports = { CLUBS };
