import React from 'react';
import {Coffee,Utensils,Croissant,Gift,ShoppingBag} from 'lucide-react';
// Icons only: these merchants are made up, so they have no logos.
const icons={coffee:Coffee,restaurant:Utensils,bakery:Croissant,gift_card:Gift};
export default function MerchantLogo({category}){const Icon=icons[category]||ShoppingBag;return <Icon size={28} strokeWidth={1.8} aria-hidden="true"/>}
