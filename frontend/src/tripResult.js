// Plain words for a finished trip, shared by the arrival card and Muta.
const reasons={
 gap_not_counted:'Part of the route was missing and the distance didn’t fit this way of travelling, so that stretch wasn’t counted.',
 fast_part_not_counted:'Part of the trip was faster than this way of travelling, so that stretch wasn’t counted.',
 speed_too_high:'The speed looked too fast for the way you chose to travel.',
 car_like_burst:'Part of the trip moved at car speed.',
 impossible_jump:'Your location jumped too far between two readings.',
 too_few_points:'We didn’t get enough location readings to measure the trip.',
 poor_accuracy:'The GPS signal was too weak to measure the trip well.',
 constant_speed:'The speed was too even to look like a real trip.',
 transit_start_not_near_stop:'The trip didn’t start near a transit stop.',
 transit_end_not_near_stop:'The trip didn’t end near a transit stop.',
 far_from_last_trip:'This trip started far from where your last one ended.'
};
const partial=['gap_not_counted','fast_part_not_counted'],order=[...Object.keys(reasons).filter(f=>!partial.includes(f)),...partial];
export const modeWord=mode=>({walk:'walk',bike:'bike ride',scooter:'scooter ride',transit:'transit trip',car:'drive'}[mode]||'trip');
/** Why a trip earned nothing or less than expected. Empty when there is nothing to explain. */
export function pointsReason(trip={}){
 const points=trip.points_awarded||0,flags=Array.isArray(trip.flags)?trip.flags:[];
 if(trip.mode==='car')return 'Driving doesn’t earn points. Your next walk, ride or bus trip will.';
 if(trip.capped||flags.includes('capped'))return points?'You’ve reached today’s points limit, so this trip was capped.':'You’ve already reached today’s points limit. Fresh start tomorrow.';
 const flag=order.find(f=>flags.includes(f));
 if(flag)return reasons[flag];
 return points?'':(trip.distance_km||0)<.1?'The trip was too short to earn points.':'This trip didn’t earn points.';
}
export function finishSummary({trip}){
 const n=trip.points_awarded||0;
 return n>0?`Trip finished. You earned ${n} ${n===1?'point':'points'}.`:`Trip finished with no points. ${pointsReason(trip)}`;
}
export const isGuest=account=>(account?.account_kind||account?.kind)==='guest';
