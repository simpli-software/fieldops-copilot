// Demo content for the Codegeist video. test/demo-data.test.js checks it against the matcher,
// so the panel shows exactly what DEMO_SCRIPT.md promises.

export const DEMO_LABEL = 'fieldops-demo';

export const tickets = [
  {
    ref: 'past-1',
    summary: 'ASSET-402 forklift mast drift and slow lift',
    description: 'Operator reports the mast drifts down about 2 inches a minute with a load. Lift speed is slow. Forklift ASSET-402, warehouse bay 3.',
    techNote: 'Replaced lift cylinder seal kit HC-4471-K. Topped up AW32 hydraulic oil. Monitor for seep at the tilt cylinder fitting.',
  },
  {
    ref: 'past-2',
    summary: 'ASSET-402 hydraulic fluid puddle under forklift',
    description: 'Night shift found a puddle of hydraulic fluid under forklift ASSET-402 at the charging station.',
    techNote: 'Tightened tilt cylinder fitting. Seal looks worn again. Recommend full hose and seal inspection next visit.',
  },
  {
    ref: 'demo-forklift',
    summary: 'Forklift ASSET-402 hydraulic leak at mast cylinder',
    description: 'Hydraulic oil leaking from the left mast cylinder on forklift ASSET-402. Unit tagged out of service.',
  },
  {
    ref: 'demo-bus',
    summary: 'School bus UNIT-12 overheating on morning route',
    description: 'Driver reports the coolant temp gauge climbing into the red on the hill on Route 9. Bus UNIT-12 pulled over and idled down.',
  },
];

export const sops = [
  {
    title: 'SOP: Forklift hydraulic leak repair',
    labels: ['sop', 'forklift', 'hydraulics', DEMO_LABEL],
    body: `<p>Applies to electric and LPG counterbalance forklifts with a hydraulic leak at the mast, lift or tilt cylinders.</p>
<h2>Safety</h2>
<ul>
<li>Lockout/tagout the key switch and disconnect the battery</li>
<li>Wear PPE: nitrile gloves and eye protection</li>
<li>Lower the forks fully and chock the wheels before working under the mast</li>
</ul>
<h2>Procedure</h2>
<ol>
<li>Clean the mast and cylinders and find the leak point with the pump running at idle</li>
<li>Check hose fittings and tighten to spec if seeping</li>
<li>Replace the lift cylinder seal kit if the rod seal is leaking</li>
<li>Refill hydraulic oil to the full mark and cycle the mast 5 times</li>
<li>Hold a rated load for 5 minutes and confirm no drift</li>
</ol>
<h2>Parts</h2>
<ul>
<li>Seal kit P/N HC-4471-K</li>
<li>Hydraulic oil AW32, Part Number: HO-AW32-5G</li>
</ul>`,
  },
  {
    title: 'SOP: School bus cooling system overheating',
    labels: ['sop', 'bus', 'cooling', DEMO_LABEL],
    body: `<p>Applies to diesel school buses showing high coolant temperature or overheating warnings.</p>
<h2>Safety</h2>
<ul>
<li>Warning: never open the radiator cap on a hot engine</li>
<li>Chock the wheels and set the parking brake</li>
</ul>
<h2>Procedure</h2>
<ol>
<li>Check coolant level in the surge tank when cold</li>
<li>Pressure test the cooling system and inspect hoses for leaks</li>
<li>Check fan clutch engagement and belt tension</li>
<li>Read fault codes for the coolant temperature sensor</li>
<li>Road test and confirm temperature stays in the normal band</li>
</ol>
<h2>Parts</h2>
<ul>
<li>Thermostat P/N TS-195-BUS</li>
<li>Fan belt P/N FB-8PK-1540</li>
</ul>`,
  },
];

/** Atlassian Document Format paragraph doc for issue descriptions and comments. */
export const adf = (text) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
