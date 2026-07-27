#!/usr/bin/env python3
"""
Find relevant subreddits to market your product.
Uses a curated list of known marketing-friendly subreddits + keyword matching.
"""

import json
import sys

# Curated list of subreddits known to be marketing/promotion friendly
# Organized by category
SUBREDDIT_CATEGORIES = {
    "general_promotion": [
        ("promotion", 100000, "General promotion subreddit - self-promo allowed"),
        ("promos", 50000, "Product promotions and deals"),
        ("offers", 30000, "Deals and offers"),
        ("deals", 500000, "Deals and discounts"),
        ("buymyapps", 5000, "Buy/sell apps and websites"),
        ("shutupandtakemymoney", 200000, "Products people want to buy"),
        ("buyitforlife", 500000, "Product recommendations and reviews"),
        ("bestof", 500000, "Best of Reddit content"),
        ("interesting", 50000, "Interesting things"),
        ("cool", 30000, "Cool stuff"),
        ("awesome", 100000, "Awesome things"),
        ("todayilearned", 20000000, "Today I Learned - high traffic"),
        ("explainlikeimfive", 15000000, "Explain Like I'm 5 - high traffic"),
    ],
    "business_entrepreneurship": [
        ("startups", 1000000, "Startups - show your startup Saturday"),
        ("entrepreneur", 500000, "Entrepreneurship"),
        ("smallbusiness", 300000, "Small business"),
        ("business", 2000000, "Business"),
        ("sideproject", 200000, "Side projects - share your work"),
        ("indiehackers", 300000, "Indie hackers - show and tell"),
        ("indie_makers", 20000, "Indie makers"),
        ("growthhacking", 100000, "Growth hacking"),
        ("digital_marketing", 50000, "Digital marketing"),
        ("marketing", 500000, "Marketing"),
        ("sales", 200000, "Sales"),
        ("ecommerce", 200000, "E-commerce"),
        ("dropship", 50000, "Dropshipping"),
        ("affiliatemarketing", 30000, "Affiliate marketing"),
        ("onlineselling", 30000, "Online selling"),
    ],
    "technology": [
        ("technology", 5000000, "Technology news and discussion"),
        ("tech", 500000, "Technology"),
        ("gadgets", 1000000, "Gadgets"),
        ("programming", 1000000, "Programming"),
        ("webdev", 500000, "Web development"),
        ("javascript", 500000, "JavaScript"),
        ("python", 1000000, "Python"),
        ("reactjs", 300000, "React"),
        ("vuejs", 100000, "Vue.js"),
        ("angular", 100000, "Angular"),
        ("nextjs", 50000, "Next.js"),
        ("nodejs", 200000, "Node.js"),
        ("typescript", 100000, "TypeScript"),
        ("dev", 100000, "Developer discussion"),
        ("developers", 50000, "Developers"),
        ("coding", 100000, "Coding"),
        ("learnprogramming", 500000, "Learn programming"),
        ("software", 50000, "Software"),
        ("softwareengineering", 30000, "Software engineering"),
        ("computerscience", 100000, "Computer science"),
        ("machinelearning", 500000, "Machine Learning"),
        ("ai", 500000, "AI"),
        ("chatgpt", 500000, "ChatGPT"),
        ("openai", 200000, "OpenAI"),
        ("deeplearning", 100000, "Deep Learning"),
        ("neuralnetworks", 30000, "Neural networks"),
        ("datascience", 200000, "Data science"),
        ("datasets", 30000, "Datasets"),
        ("ml", 30000, "Machine Learning"),
        ("technologies", 100000, "Emerging technologies"),
        ("future", 50000, "Future tech"),
        ("emerging_tech", 30000, "Emerging tech"),
    ],
    "design_ux_ui": [
        ("design", 200000, "Design"),
        ("ui_design", 50000, "UI Design"),
        ("ux_design", 50000, "UX Design"),
        ("web_design", 200000, "Web design"),
        ("graphic_design", 200000, "Graphic design"),
        ("logodesign", 30000, "Logo design"),
        ("design_critiques", 30000, "Design critiques"),
        ("freedesign", 50000, "Free design"),
        ("userexperience", 30000, "User experience"),
        ("usability", 30000, "Usability"),
        ("interactiondesign", 20000, "Interaction design"),
        ("designinspiration", 30000, "Design inspiration"),
        ("minimalism", 50000, "Minimalism"),
    ],
    "productivity_tools": [
        ("productivity", 500000, "Productivity"),
        ("lifehacks", 1000000, "Life hacks"),
        ("notion", 100000, "Notion"),
        ("obsidian", 50000, "Obsidian"),
        ("todoist", 30000, "Todoist"),
        ("getdisciplined", 30000, "Discipline"),
        ("nopolitics", 30000, "No politics"),
        ("zen", 20000, "Zen habits"),
        ("minimalism", 50000, "Minimalism"),
        ("productivityapps", 20000, "Productivity apps"),
        ("tools", 30000, "Tools"),
        ("software", 50000, "Software"),
        ("apps", 30000, "Apps"),
        ("mobile", 100000, "Mobile"),
        ("android", 500000, "Android"),
        ("iphone", 500000, "iPhone"),
        ("ios", 200000, "iOS"),
        ("windows", 200000, "Windows"),
        ("macos", 100000, "macOS"),
        ("linux", 300000, "Linux"),
        ("opensource", 100000, "Open source"),
        ("selfhosted", 50000, "Self-hosted"),
        ("nocode", 50000, "No-code tools"),
        ("bubble", 20000, "Bubble"),
        ("zapier", 20000, "Zapier"),
        ("automate", 30000, "Automation"),
    ],
    "feedback_reviews": [
        ("feedback", 30000, "Feedback"),
        ("reviews", 50000, "Reviews"),
        ("recommendations", 50000, "Recommendations"),
        ("suggest", 30000, "Suggestions"),
        ("askreddit", 30000000, "Ask Reddit - high traffic"),
        ("askmen", 500000, "Ask Men"),
        ("askwomen", 500000, "Ask Women"),
        ("askacademia", 30000, "Ask Academia"),
        ("askengineers", 50000, "Ask Engineers"),
        ("askprofessors", 20000, "Ask Professors"),
        ("help", 50000, "Help"),
        ("needadvice", 100000, "Need advice"),
        ("advice", 30000, "Advice"),
        ("testimonials", 20000, "Testimonials"),
        ("case", 20000, "Case studies"),
    ],
    "showcase_demo": [
        ("showcase", 30000, "Showcase"),
        ("demo", 20000, "Demo"),
        ("beta", 20000, "Beta testing"),
        ("testing", 30000, "Testing"),
        ("beta Testers", 20000, "Beta testers"),
        ("getstudying", 30000, "Get studying"),
        ("studytools", 20000, "Study tools"),
        ("education", 100000, "Education"),
        ("elearning", 20000, "E-learning"),
        ("onlinelearning", 30000, "Online learning"),
        ("learnuselesstalents", 20000, "Learn useless talents"),
        ("Iwanttolearn", 50000, "I want to learn"),
        ("learnprogramming", 500000, "Learn programming"),
        ("learnpython", 200000, "Learn Python"),
        ("learnjavascript", 50000, "Learn JavaScript"),
    ],
}

def get_all_subreddits():
    """Get all subreddits from all categories."""
    all_subs = []
    for category, subs in SUBREDDIT_CATEGORIES.items():
        for name, subscribers, desc in subs:
            all_subs.append({
                "name": name,
                "subscribers": subscribers,
                "active_accounts": 0,
                "title": name,
                "description": desc,
                "over18": False,
                "url": f"https://reddit.com/r/{name}",
                "category": category
            })
    return all_subs

def filter_by_keywords(subreddits, keywords):
    """Filter subreddits by keyword relevance."""
    if not keywords:
        return subreddits

    keywords_lower = [kw.lower() for kw in keywords]
    scored = []

    for sub in subreddits:
        name_lower = sub["name"].lower()
        desc_lower = sub["description"].lower()
        title_lower = sub["title"].lower()
        category_lower = sub.get("category", "").lower()

        score = 0
        for kw in keywords_lower:
            if kw in name_lower:
                score += 3
            if kw in desc_lower:
                score += 2
            if kw in title_lower:
                score += 2
            if kw in category_lower:
                score += 1

        # Boost by subscriber count (log scale)
        import math
        score += math.log10(max(sub["subscribers"], 10))

        if score > 0:
            scored.append((sub, score))

    scored.sort(key=lambda x: x[1], reverse=True)
    return [sub for sub, score in scored]

def main():
    if len(sys.argv) > 1:
        keywords = sys.argv[1:]
    else:
        keywords = ["saas", "productivity", "tool", "app", "software", "startup"]

    print(f"Finding subreddits for keywords: {keywords}")
    print("=" * 70)

    all_subs = get_all_subreddits()
    print(f"Total curated subreddits: {len(all_subs)}")

    filtered = filter_by_keywords(all_subs, keywords)
    print(f"Matched {len(filtered)} subreddits\n")

    print(f"{'Subreddit':<30} {'Category':<20} {'Subscribers':>12}  Description")
    print("-" * 100)

    for sub in filtered[:40]:
        print(f"r/{sub['name']:<28} {sub['category']:<20} {sub['subscribers']:>12,}  {sub['description'][:40]}")

    print("\n" + "=" * 70)
    print("Full list saved to subreddits.json")

    with open("subreddits.json", "w") as f:
        json.dump(filtered, f, indent=2)

    return filtered

if __name__ == "__main__":
    main()
