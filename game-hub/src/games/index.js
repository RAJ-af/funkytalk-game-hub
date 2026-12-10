// Add a new game = add a file here (Carrom is next). Interface:
// init(players,opts) act(state,seat,action) timeout(state,seat) leave(state,seat) view(state) turnSeat(state)
module.exports = {
  xo: require('./xo'),
  snakes: require('./snakes'),
  ludo: require('./ludo'),
  carrom: require('./carrom'),
};
