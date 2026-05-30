// Random cool-themed phrase picked once per page load. Inline scripts
// are blocked under MV3 default CSP, so this lives in its own file.

const PHRASES = [
  'stay cool',
  'cool beans',
  'keep a cool head',
  'cool as a cucumber',
  'cool as ice',
  'be cool',
  'cool down',
  'll cool j',
  'cool runnings',
  'pretty cool',
  'cool hand luke',
  'too cool for school',
  'the coolest cat in town',
  'cool kids only',
  'play it cool',
  'cool customer',
  'cool your jets',
  'ice cold cool',
  'cool to be kind',
  'cool, calm, collected',
  'cool story bro',
  'cool whip',
  'cool breeze',
  'one cool dude',
  'absolutely cool',
  'just keep cool',
  'cooler than the other side of the pillow',
  'a cool million',
  'cool guy energy',
  'definitely cool',
  'cool, cool, cool',
  'so very cool',
]

const el = document.getElementById('phrase')
if (el) {
  el.textContent = PHRASES[Math.floor(Math.random() * PHRASES.length)]
}
