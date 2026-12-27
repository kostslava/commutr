import React,{useEffect} from 'react';
import './privacy.css';
const contact='m.shahmeer.khan8@gmail.com';
export const isPrivacyPage=path=>/^\/privacy\/?$/.test(path);
// Every sentence here describes what the code does today. Change the code, change this page.
export default function Privacy(){
 useEffect(()=>{const before=document.title;document.title='Privacy · Commutr';return()=>{document.title=before}},[]);
 return <main className="privacy">
  <a className="privacy-home" href="/">Back to Commutr</a>
  <h1>Privacy</h1>
  <p className="privacy-date">Last updated December 27, 2026</p>
  <p>Commutr is a student project that gives points for walking, biking and taking transit in Kitchener-Waterloo. This page covers what the app collects, where it goes, and how to have it deleted.</p>

  <h2>What we collect and why</h2>
  <h3>Your Google profile</h3>
  <p>If you sign in with Google, we save your name, your email address if Google has verified it, and the ID number Google uses for your account. The ID number is how we recognize you next time. We don’t save your Google photo, and we never see your password.</p>
  <h3>Your location</h3>
  <p>Your browser asks before sharing your location. We use it when you plan a route, when you tap “Use my location” to set your home, and while you record a trip.</p>
  <p>During a trip, the app sends us GPS points: where you were, how accurate the reading was, and the time. We use them to measure the distance, notice when you arrive, work out your points and catch car rides logged as walks.</p>
  <h3>Your trips and activity</h3>
  <p>We save each trip’s travel mode, start and end times, destination, distance, points and the results of our checks. We also save your points, eco score, streak, saved places, clubs and the rewards you redeem. The app needs these to work.</p>
  <p>If you join a club, its other members can get your first name and your steps for the week.</p>
  <h3>What you type or say</h3>
  <p>We use your place searches, chat messages and voice calls to answer you. We don’t save your messages or calls to your account.</p>
  <h3>Your IP address</h3>
  <p>The server uses it to limit repeated sign-ins and heavy use of the demo. It’s held in memory, not saved in our database.</p>
  <p>The app has no ads and no analytics trackers.</p>

  <h2>If you only try the demo</h2>
  <p>The demo doesn’t need your name or email. Your demo trips, including any real GPS points you record, stay in the server’s memory, separate from everyone else’s. A photo you add to a demo trip stays in your browser and isn’t uploaded.</p>

  <h2>Where it’s stored</h2>
  <ul>
   <li><strong>Accounts and trips</strong> are in a database hosted by Turso. Our server, hosted by Render, keeps a working copy.</li>
   <li><strong>Your browser</strong> keeps a sign-in cookie, a short-lived cookie used while you sign in with Google, and your current trip’s route and unsent GPS points, so a lost connection doesn’t lose your trip. It also keeps demo photo-trip results and the sample clubs you join. Signing out clears all of this except the short-lived cookie, which expires within an hour.</li>
  </ul>

  <h2>Who else receives data</h2>
  <p>The services your browser contacts directly also see your IP address.</p>
  <ul>
   <li><strong>Vercel and Render</strong> host the app and its server, so everything you send us passes through them.</li>
   <li><strong>Turso</strong> stores accounts and trips.</li>
   <li><strong>Google sign-in and Google Fonts</strong> are loaded by your browser. Google handles the sign-in itself.</li>
   <li><strong>Google Gemini</strong> gets your chat messages, recent messages from the same chat with Muta, and the points, eco score, streak, rewards and clubs needed to answer. It also gets the screen you’re on, the mode of any trip in progress and the results of things Muta does for you, such as a reward code. For trip plans it gets the names of your start and destination, distances, times and nearby transit stops. We don’t send it your name, email or coordinates, unless you type them yourself.</li>
   <li><strong>ElevenLabs</strong> runs voice calls with Muta. It gets your microphone audio during the call, plus what Muta looks up for you: points, eco score, streak, rewards, clubs, places and planned routes. It also gets the screen you’re on, the mode of any trip in progress and the results of things Muta does for you, such as a finished trip or a reward code. A planned route includes the coordinates of where it starts, which can be your current location or your home. ElevenLabs also turns replies in the Community help chat into speech.</li>
   <li><strong>OpenStreetMap</strong> gets the places you search for and the parts of the map you view. If you ask Muta for somewhere a certain distance away, it also gets a search area around your saved home.</li>
   <li><strong>Valhalla</strong>, a public route server run by FOSSGIS, gets the start and end coordinates of walking and biking routes. We don’t send it your name or account.</li>
  </ul>

  <h2>How long we keep it</h2>
  <ul>
   <li><strong>Accounts, trips and GPS points</strong> stay until you ask us to delete them. Nothing deletes them automatically. You can remove saved places and leave clubs in the app.</li>
   <li><strong>Sign-ins</strong> last 30 days, or until you sign out.</li>
   <li><strong>Demos</strong> are deleted after about 24 hours without use, or sooner if you sign out, sign in with Google, the server restarts or we need the space.</li>
   <li><strong>Recent searches, routes and trip plans</strong> are reused for up to 24 hours to avoid repeat requests. The text and audio of Community help chat replies are kept without your name or account. All of these are temporary files or memory on our server, and are cleared when it restarts.</li>
  </ul>
  <p>We don’t control how long the services above keep what they receive. Their own privacy policies cover that.</p>

  <h2>How to delete your data</h2>
  <p>There’s no delete button in the app yet. Email <a href={`mailto:${contact}`}>{contact}</a> from the address you use to sign in and ask us to delete your account. We’ll delete it by hand, along with your trips, GPS points, saved places, clubs and rewards.</p>
  <p>You can use the same address for any question about your data.</p>
 </main>;
}
