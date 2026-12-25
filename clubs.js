'use strict';

const CLUBS = [
  // PREMIER LEAGUE
  { code: 'MCI', name: 'MANCHESTER CITY', shortName: 'Man City', league: 'Premier League', emojiId: '1586158703894204492', color: '#6CABDD' },
  { code: 'MUN', name: 'MANCHESTER UNITED', shortName: 'Man United', league: 'Premier League', emojiId: '1586158705601282078', color: '#DA291C' },
  { code: 'LIV', name: 'LIVERPOOL', shortName: 'Liverpool', league: 'Premier League', emojiId: '1586158707962683586', color: '#C8102E' },
  { code: 'CHE', name: 'CHELSEA', shortName: 'Chelsea', league: 'Premier League', emojiId: '1586158709598584843', color: '#034694' },
  { code: 'ARS', name: 'ARSENAL', shortName: 'Arsenal', league: 'Premier League', emojiId: '1586158710743375973', color: '#EF0107' },
  { code: 'TOTT', name: 'TOTTENHAM', shortName: 'Tottenham', league: 'Premier League', emojiId: '1586158712203124878', color: '#132257' },
  { code: 'AST', name: 'ASTON VILLA', shortName: 'Aston Villa', league: 'Premier League', emojiId: '1586158713574658048', color: '#670E36' },
  { code: 'NOTT', name: 'NOTTINGHAM FOREST', shortName: 'Nott. Forest', league: 'Premier League', emojiId: '1586158715118293035', color: '#DD0000' },

  // LA LIGA
  { code: 'RMA', name: 'REAL MADRID', shortName: 'Real Madrid', league: 'La Liga', emojiId: '1586158716808466534', color: '#FFFFFF' },
  { code: 'BAR', name: 'BARCELONA', shortName: 'Barcelona', league: 'La Liga', emojiId: '1586158718339387562', color: '#A50044' },
  { code: 'ATM', name: 'ATLÉTICO MADRID', shortName: 'Atlético Madrid', league: 'La Liga', emojiId: '1586158720189206549', color: '#CB3524' },
  { code: 'SEV', name: 'SEVILLA', shortName: 'Sevilla', league: 'La Liga', emojiId: '1586158722668040348', color: '#D40026' },
  { code: 'CVF', name: 'VILLARREAL', shortName: 'Villarreal', league: 'La Liga', emojiId: '1586158723590656182', color: '#FFE114' },
  { code: 'RSO', name: 'REAL SOCIEDAD', shortName: 'Real Sociedad', league: 'La Liga', emojiId: '1586158725243338797', color: '#0067B1' },
  { code: 'RBT', name: 'REAL BETIS', shortName: 'Real Betis', league: 'La Liga', emojiId: '1586158726769807443', color: '#00954C' },
  { code: 'ATH', name: 'ATHLETIC CLUB', shortName: 'Athletic Club', league: 'La Liga', emojiId: '1586158727994810460', color: '#EE2523' },

  // SERIE A TIM
  { code: 'MIL', name: 'MILAN', shortName: 'Milan', league: 'Serie A TIM', emojiId: '1586158729458622496', color: '#FB090B' },
  { code: 'INT', name: 'INTER', shortName: 'Inter', league: 'Serie A TIM', emojiId: '1586158731522215966', color: '#010E80' },
  { code: 'COMO', name: 'COMO', shortName: 'Como', league: 'Serie A TIM', emojiId: '1586158732755337228', color: '#0047AB' },
  { code: 'NAP', name: 'NAPOLI', shortName: 'Napoli', league: 'Serie A TIM', emojiId: '1586158733954650333', color: '#0080C8' },
  { code: 'JUV', name: 'JUVENTUS', shortName: 'Juventus', league: 'Serie A TIM', emojiId: '1586158736152727735', color: '#FFFFFF' },
  { code: 'LAZ', name: 'LAZIO', shortName: 'Lazio', league: 'Serie A TIM', emojiId: '1586158737519939584', color: '#87D8F7' },
  { code: 'ROM', name: 'ROMA', shortName: 'Roma', league: 'Serie A TIM', emojiId: '1586158738736283662', color: '#8E1F2F' },
  { code: 'FIO', name: 'FIORENTINA', shortName: 'Fiorentina', league: 'Serie A TIM', emojiId: '1586158740149768294', color: '#4F2E83' },

  // LIGUE 1
  { code: 'PSG', name: 'PSG', shortName: 'PSG', league: 'Ligue 1', emojiId: '1586158741542281236', color: '#004170' },
  { code: 'LYON', name: 'LYON', shortName: 'Lyon', league: 'Ligue 1', emojiId: '1586158742884454480', color: '#DA001A' },
  { code: 'OLM', name: 'MARSEILLE', shortName: 'Marseille', league: 'Ligue 1', emojiId: '1586158744197275699', color: '#2FAEE0' },
  { code: 'NICE', name: 'NICE', shortName: 'Nice', league: 'Ligue 1', emojiId: '1586158745736581231', color: '#ED1C24' },
  { code: 'PFC', name: 'PARIS FC', shortName: 'Paris FC', league: 'Ligue 1', emojiId: '1586158750799233117', color: '#0033A0' },
  { code: 'LENS', name: 'LENS', shortName: 'Lens', league: 'Ligue 1', emojiId: '1586158752023715901', color: '#EC1C24' },
  { code: 'MON', name: 'MONACO', shortName: 'Monaco', league: 'Ligue 1', emojiId: '1586158753256837181', color: '#E51B22' },
  { code: 'LILLE', name: 'LILLE', shortName: 'Lille', league: 'Ligue 1', emojiId: '1586158754573848606', color: '#E01E13' },
];

module.exports = { CLUBS };
