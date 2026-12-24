// Suggests an expense category from its description ("Dinner at Thalassa" -> food).
// The word that appears first in the description wins.

const WORDS = {
  food: 'food dinner lunch breakfast brunch snack snacks coffee tea chai cafe restaurant pizza burger biryani meal meals drinks beer wine bar pub swiggy zomato grocery groceries juice dessert icecream bakery dosa idli thali barbecue bbq shack seafood',
  travel: 'cab cabs taxi uber ola rapido auto rickshaw flight flights train trains bus fuel petrol diesel toll tolls parking metro ferry airport scooter bike rental car',
  stay: 'hotel hotels villa hostel airbnb resort room rooms stay homestay lodge camp camping checkin',
  shopping: 'shopping clothes souvenir souvenirs amazon flipkart myntra gift gifts shoes mall market',
  fun: 'movie movies cinema party game games scuba diving trek trekking museum entry show concert club tour cruise boating safari tickets park spa',
  bills: 'rent electricity water wifi internet gas maintenance bill bills recharge netflix subscription cleaning maid laundry',
};

const RES = Object.entries(WORDS).map(([id, words]) => [id, new RegExp(`(?:^|[^a-z])(?:${words.replace(/ /g, '|')})(?![a-z])`, 'i')]);

export function guessCategory(desc) {
  let best = '';
  let at = Infinity;
  for (const [id, re] of RES) {
    const m = re.exec(desc);
    if (m && m.index < at) {
      best = id;
      at = m.index;
    }
  }
  return best;
}
