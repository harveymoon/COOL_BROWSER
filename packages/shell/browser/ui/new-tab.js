// Rotating cool-themed phrases. Inline scripts are blocked under MV3
// default CSP, so this lives in its own file. Picks a random phrase
// every ~6 seconds with a fade transition.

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
  let lastIndex = -1
  // Set an initial random phrase so two opens in a row don't show the
  // same one.
  let start = Math.floor(Math.random() * PHRASES.length)
  el.textContent = PHRASES[start]
  lastIndex = start

  function next() {
    let i = Math.floor(Math.random() * PHRASES.length)
    if (i === lastIndex) i = (i + 1) % PHRASES.length
    lastIndex = i
    el.classList.add('fading')
    setTimeout(() => {
      el.textContent = PHRASES[i]
      el.classList.remove('fading')
    }, 700)
  }
  setInterval(next, 6000)
}
