/*
 * Other Half — coach core logic.
 * Pure logic, no DOM. Runs in the browser (global `OtherHalfCoach`)
 * and in Node (module.exports) so it can be unit-tested.
 *
 * Implements Build_a_standalone_web_application_called_Other_Half..md:
 *  - personality rules (never a yes-man, challenge excuses not worth)
 *  - reality-check claim classification
 *  - structured persistent memory (18 categories)
 *  - journey loop: diagnose -> constraint -> one next action -> evidence -> update
 *  - crisis override: exit coach mode, give urgent resources
 */
(function (global) {
  "use strict";

  var GREETING =
    "We start from now. Tell me what you are trying to change, build, escape, or achieve. Be specific. I will help you turn it into something real.";

  var CRISIS_RE =
    /\b(suicid\w*|kill myself|killing myself|want to die|end my life|self[- ]harm|harm myself|hurt myself|no reason to live)\b/i;
  var ABUSE_RE = /\b(abused|abuse at home|being abused|domestic abuse)\b/i;

  function emptyMemory() {
    return {
      active_journey: { primary_goal: null, secondary_goal: null, summary: null, started_at: null },
      goals: [],               // {text, kind, status, created_at}
      current_constraint: null,
      actions_taken: [],       // {text, at}
      evidence_submitted: [],  // {text, at}
      results: [],             // {text, at}
      claims: [],              // {text, classification, at}
      contradictions: [],      // {text, at}
      avoidance_patterns: [],  // {text, count, at}
      excuses: [],             // {text, at}
      skills_resources: [],    // {text, at}
      constraints: [],         // {text, at}
      decisions: [],           // {text, at}
      open_questions: [],      // {text, at}
      next_actions: [],        // {text, due, evidence_required, status, at}
      user_preferences: [],    // {text, at}
      communication_boundaries: [], // {text, at}
      important_dates: [],     // {text, at}
      updated_at: null
    };
  }

  function clone(obj) { return JSON.parse(JSON.stringify(obj)); }
  function todayISO() { return new Date().toISOString().slice(0, 10); }
  function fmtDate(d) {
    return d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
  }
  function nextFriday() {
    var d = new Date(); d.setHours(12, 0, 0, 0);
    var add = (5 - d.getDay() + 7) % 7; if (add === 0) add = 7;
    d.setDate(d.getDate() + add); return d;
  }
  function tomorrow() { var d = new Date(); d.setDate(d.getDate() + 1); return d; }
  function cap(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }
  function clean(s) { return String(s || "").replace(/\s+/g, " ").trim(); }
  function pushUnique(list, item, keyFn) {
    var k = keyFn ? keyFn(item) : JSON.stringify(item);
    for (var i = 0; i < list.length; i++) {
      var ek = keyFn ? keyFn(list[i]) : JSON.stringify(list[i]);
      if (ek === k) return false;
    }
    list.push(item); return true;
  }
  function truncate(s, n) { s = clean(s); return s.length > n ? s.slice(0, n - 1) + "…" : s; }

  /* ---------------- claim classification (reality check) ---------------- */
  function classify(text) {
    var t = " " + text.toLowerCase() + " ";
    var hasNumberResult = /\b(sent|contacted|messaged|emailed|called|booked|sold|made|earned|got)\b[^.]{0,40}\b\d+\b/.test(t)
      || /\b\d+\s*(replies|responses|calls booked|bookings|sales|clients|customers|£|pounds)\b/.test(t);
    if (hasNumberResult) return "evidence";
    if (/\b(fact is|actually|the truth is)\b/.test(t)) return "fact";
    if (/\b(i'll try|i will try|i'll figure|figure it out|soon|working on it|start tomorrow|starting tomorrow|get around to)\b/.test(t)
      && !/\b(i will|i'll)\s+\w+\s+by\s+(friday|tomorrow|monday|tuesday|wednesday|thursday|saturday|sunday|\d)/.test(t))
      return "vague intention";
    if (/\b(not ready|need more confidence|confidence first|need to learn more first|not yet|wait until|need (more )?money first|when i have)\b/.test(t))
      return "excuse";
    if (/\b(i'm serious|im serious|i am serious|i'm committed|i am committed|i'm motivated|i really want (this|it)|i'm different)\b/.test(t))
      return "identity claim";
    if (/\b(i will|i'll|i'm going to|im going to|i plan to)\b[^.]{3,80}\b(by|before|at)\s+(\d|friday|tomorrow|monday|tuesday|wednesday|thursday|saturday|sunday|today|tonight)\b/.test(t))
      return "commitment";
    if (/\b(£\s?\d|broke|have (a |no )?(laptop|phone|internet)|in the uk|live in|hours?\s+(per|a)\s+week|years? (of )?experience|no experience|never (sold|worked))\b/.test(t))
      return "fact";
    if (/\b(i think|probably|maybe|might work|should work|people (say|will)|everybody)\b/.test(t))
      return "assumption";
    if (/\b(i feel|i'm scared|i'm afraid|i feel like|overwhelmed|anxious)\b/.test(t))
      return "emotional avoidance";
    return "interpretation";
  }

  /* ---------------- memory extraction ---------------- */
  function extract(text, mem) {
    var raw = clean(text);
    var t = " " + raw.toLowerCase() + " ";
    var at = todayISO();
    var found = { goals: [], facts: [], actions: [], evidence: [], results: [], constraints: [] };

    function addGoal(textVal, kind) {
      textVal = cap(truncate(textVal, 120));
      if (!textVal) return;
      found.goals.push(textVal);
      var exists = mem.goals.some(function (g) { return g.text.toLowerCase() === textVal.toLowerCase() && g.status === "active"; });
      if (!exists) mem.goals.push({ text: textVal, kind: kind || "goal", status: "active", created_at: at });
      if (kind === "primary" && !mem.active_journey.primary_goal) mem.active_journey.primary_goal = textVal;
      if (kind === "secondary" && !mem.active_journey.secondary_goal) mem.active_journey.secondary_goal = textVal;
    }

    // --- money / position (fact) ---
    var money = raw.match(/£\s?\d[\d,]*/);
    if (money) {
      var m = "Has " + money[0].replace(/\s+/g, "") + " currently";
      if (/broke|£\s?0\b/.test(t)) m = "Currently broke, " + money[0].replace(/\s+/g, "") + " to their name";
      pushUnique(mem.constraints, { text: m, at: at }, function (x) { return x.text; });
      pushUnique(mem.claims, { text: truncate(raw, 160), classification: "fact", at: at },
        function (x) { return x.text + x.classification; });
      found.facts.push(m); found.constraints.push(m);
      if (!mem.current_constraint && /£\s?0\b|broke/.test(t)) mem.current_constraint = "No money — cannot fund months of unpaid learning before proof or income";
    } else if (/\bbroke\b/.test(t)) {
      pushUnique(mem.constraints, { text: "Describes self as broke", at: at }, function (x) { return x.text; });
      found.constraints.push("Describes self as broke");
    }

    // --- recognised ventures from the spec example + generic goal patterns ---
    if (/appointment setting|appointment setter/.test(t)) {
      addGoal(money && /£\s?0|broke/.test(t) ? "Generate income through appointment setting" : "Work in appointment setting",
        (money || /broke/.test(t)) ? "primary" : "goal");
    }
    if (/jewellery|jewelry/.test(t)) {
      addGoal("Fund and build a jewellery business", "secondary");
    }
    var generic = raw.match(/\b(?:plan is to|goal is|i want to|i'?m trying to|trying to|aim is to|intend to)\s+([^.!?]{4,90})/i);
    if (generic) {
      var g = clean(generic[1]).replace(/\s+(and|to|so|because)\s+fund.*$/i, "").replace(/,$/, "");
      var already = mem.goals.some(function (x) { return g.toLowerCase().indexOf(x.text.toLowerCase().slice(0, 18)) > -1; });
      if (!already && !/appointment setting|jewellery/.test(g.toLowerCase())) addGoal(g, "goal");
    }
    var fund = raw.match(/fund (?:my |a |the )?([^.!?]{3,60})/i);
    if (fund && !/jewellery|jewelry/.test(fund[1].toLowerCase())) addGoal("Fund " + clean(fund[1]), "secondary");

    // refresh journey pointers from goals if unset
    if (!mem.active_journey.primary_goal) {
      var p = mem.goals.filter(function (g) { return g.status === "active"; })[0];
      mem.active_journey.primary_goal = p ? p.text : null;
    }
    if (!mem.active_journey.started_at && mem.goals.length) mem.active_journey.started_at = at;

    // --- resources: hours, equipment, location, experience, network ---
    var hrs = raw.match(/(\d{1,3})\s*hours?\s*(?:per|a)\s*week/i);
    if (hrs) {
      var h = "Can work " + hrs[1] + " hours per week on this";
      pushUnique(mem.skills_resources, { text: h, at: at }, function (x) { return x.text; }); found.facts.push(h);
    }
    [["laptop", /\blaptop\b/], ["phone", /\bphone\b/], ["internet access", /\binternet\b/]].forEach(function (pair) {
      var label = pair[0], re = pair[1];
      if (!re.test(t)) return;
      var no = new RegExp("(don'?t|do not|no|without)[^.]{0,25}" + label).test(t) || new RegExp("no " + label).test(t);
      var txt = (no ? "No " : "Has ") + (label === "internet access" ? "internet access" : "a " + label);
      pushUnique(mem.skills_resources, { text: txt, at: at }, function (x) { return x.text; }); found.facts.push(txt);
      if (no) { pushUnique(mem.constraints, { text: "Lacks " + label, at: at }, function (x) { return x.text; }); }
    });
    if (/\b(in the uk|uk based|live in (london|england|scotland|wales|uk|manchester|birmingham|leeds|glasgow|edinburgh)|based in the uk)\b/.test(t)) {
      pushUnique(mem.skills_resources, { text: "In the UK", at: at }, function (x) { return x.text; }); found.facts.push("In the UK");
    }
    var exp = raw.match(/(\d+)\s*years?\s*(?:of\s*)?(experience|in\s+[^.!?]{3,40})/i);
    if (exp) {
      var e = "Experience: " + truncate(clean(raw), 110);
      pushUnique(mem.skills_resources, { text: e, at: at }, function (x) { return x.text; }); found.facts.push(e);
    }
    if (/no (experience|network|sales exposure|saler? experience)/.test(t) || /never (sold|worked in sales)/.test(t)) {
      var ne = "No prior sales evidence stated";
      pushUnique(mem.constraints, { text: ne, at: at }, function (x) { return x.text; }); found.constraints.push(ne);
    }
    if (/existing network|have (a |some )?network|my network/.test(t)) {
      pushUnique(mem.skills_resources, { text: "Has an existing network they can contact", at: at }, function (x) { return x.text; });
    }
    var understands = raw.match(/(?:understand|know well enough|know)\s+(?:the\s+)?([a-z][a-z ]{2,40}?)(?:\s+business|\s+well enough)/i)
      || raw.match(/\bunderstand\s+([a-z][a-z ]{2,40}?)(?:\.|,|$)/i);
    if (understands) {
      var u = "Understands " + clean(understands[1]) + " businesses well enough to contact";
      pushUnique(mem.skills_resources, { text: u, at: at }, function (x) { return x.text; }); found.facts.push(u);
    }

    // --- weakest link / constraint named by the user ---
    var weak = raw.match(/(?:weakest (?:link|point) is|struggle (?:with|is)|problem is|hardest part is|stuck on)\s+([^.!?]{3,70})/i);
    if (weak) {
      mem.current_constraint = cap(truncate(clean(weak[1]), 140));
      pushUnique(mem.constraints, { text: "Named constraint: " + mem.current_constraint, at: at }, function (x) { return x.text; });
      found.constraints.push(mem.current_constraint);
    }

    // --- actions / evidence / results with numbers ---
    var sentences = raw.split(/(?<=[.!?])\s+/);
    sentences.forEach(function (s) {
      var sl = s.toLowerCase();
      var actionRe = /\b(sent|contacted|messaged|emailed|called|applied|posted|built|launched|spoke to|pitched)\b[^.]*\b\d+\b/;
      var resultRe = /\b(got|received|had|booked|made|earned|sold|closed)\b[^.]*(\d+|£\s?\d)[^.]*\b(replies|responses|calls?|bookings?|sales?|clients?|customers?|£|pounds|appointments?)\b/;
      if (actionRe.test(sl)) {
        var a = truncate(clean(s), 160);
        pushUnique(mem.actions_taken, { text: a, at: at }, function (x) { return x.text; });
        pushUnique(mem.evidence_submitted, { text: a, at: at }, function (x) { return x.text; });
        found.actions.push(a); found.evidence.push(a);
      }
      if (resultRe.test(sl)) {
        var r = truncate(clean(s), 160);
        pushUnique(mem.results, { text: r, at: at }, function (x) { return x.text; });
        pushUnique(mem.evidence_submitted, { text: r, at: at }, function (x) { return x.text; });
        found.results.push(r); found.evidence.push(r);
      }
      if (!actionRe.test(sl) && !resultRe.test(sl) && (/\b(i (sent|called|emailed|messaged|contacted|applied|posted|built|launched|spoke|pitched|did|worked|finished|completed) )\b/.test(sl) || /\b(done|finished|completed)\b[^.]*\b(today|yesterday|this week)\b/.test(sl))) {
        var a2 = truncate(clean(s), 160);
        pushUnique(mem.actions_taken, { text: a2, at: at }, function (x) { return x.text; });
        found.actions.push(a2);
      }
    });

    // --- tried already ---
    var tried = raw.match(/\b(?:already\s+)?tried\s+([^.!?]{3,90})/i);
    if (tried) {
      var tr = "Already tried: " + truncate(clean(tried[1]), 120);
      pushUnique(mem.actions_taken, { text: tr, at: at }, function (x) { return x.text; });
    }

    // --- decisions, preferences, boundaries, name ---
    var decided = raw.match(/\b(i (?:decided|chose|will go with)|decision[: ])\s*([^.!?]{3,90})/i);
    if (decided) pushUnique(mem.decisions, { text: cap(truncate(clean(decided[2]), 140)), at: at }, function (x) { return x.text; });
    var name = raw.match(/\b(?:my name is|call me|i am|i'm)\s+([A-Z][a-z]{1,20})\b/);
    if (name && !/^(Serious|Broke|Trying|Going|Not|Here|Looking)$/i.test(name[1])) {
      pushUnique(mem.user_preferences, { text: "Name / what to call them: " + name[1], at: at }, function (x) { return x.text; });
    }
    var bound = raw.match(/\b(don'?t|do not|never)\s+(mention|call me|talk about|bring up)\s+([^.!?]{2,60})/i);
    if (bound) pushUnique(mem.communication_boundaries, { text: "Do not " + bound[2] + " " + clean(bound[3]), at: at }, function (x) { return x.text; });
    raw.split(/(?<=[.!?])\s+/).forEach(function (s) {
      if (/\b(prefer|please be|be (blunt|direct|gentle|honest))\b/i.test(s)) {
        pushUnique(mem.user_preferences, { text: truncate(clean(s), 140), at: at }, function (x) { return x.text; });
      }
    });

    // --- important dates ---
    if (/\bby\s+(friday|monday|tuesday|wednesday|thursday|saturday|sunday)\b/i.test(raw)) {
      var dayName = raw.match(/\bby\s+(friday|monday|tuesday|wednesday|thursday|saturday|sunday)\b/i)[1];
      var d = nextWeekday(dayName);
      pushUnique(mem.important_dates, { text: "Deadline: by " + dayName + " (" + fmtDate(d) + ")", at: at }, function (x) { return x.text; });
    }
    var explicit = raw.match(/\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}\s+(january|february|march|april|may|june|july|august|september|october|november|december)\b/i);
    if (explicit) pushUnique(mem.important_dates, { text: "Date mentioned: " + explicit[0], at: at }, function (x) { return x.text; });

    // --- claim record + avoidance/excuse bookkeeping ---
    var cls = classify(raw);
    pushUnique(mem.claims, { text: truncate(raw, 160), classification: cls, at: at },
      function (x) { return x.text + x.classification; });
    if (cls === "excuse" || cls === "vague intention" || cls === "emotional avoidance") {
      if (cls !== "vague intention") pushUnique(mem.excuses, { text: truncate(raw, 160), at: at }, function (x) { return x.text; });
      var pattern = cls === "excuse" ? "Uses preparation/conditions as a reason not to act"
        : cls === "vague intention" ? "Commitments stay vague (no specific action, time, or proof)"
        : "Avoids exposure by waiting on internal state (confidence/readiness)";
      var existing = mem.avoidance_patterns.filter(function (p) { return p.text === pattern; })[0];
      if (existing) existing.count += 1; else mem.avoidance_patterns.push({ text: pattern, count: 1, at: at });
    }

    // contradictions already visible
    detectContradictions(raw, mem, at);
    mem.updated_at = new Date().toISOString();
    return { classification: cls, found: found };
  }

  function nextWeekday(dayName) {
    var days = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
    var target = days.indexOf(dayName.toLowerCase());
    var d = new Date(); d.setHours(12, 0, 0, 0);
    var add = (target - d.getDay() + 7) % 7; if (add === 0) add = 7;
    d.setDate(d.getDate() + add); return d;
  }

  function hasMoneyConstraint(mem) {
    return mem.constraints.some(function (c) { return /£0|broke/i.test(c.text); });
  }
  function weakestLink(mem) {
    var hay = ((mem.current_constraint || "") + " " + mem.constraints.map(function (c) { return c.text; }).join(" ")).toLowerCase();
    var options = ["finding prospects", "prospects", "writing outreach", "outreach", "handling rejection", "rejection", "closing", "closing a call", "delivering", "delivering the work"];
    for (var i = 0; i < options.length; i++) if (hay.indexOf(options[i]) > -1) return options[i];
    return null;
  }

  function detectContradictions(raw, mem, at) {
    var t = raw.toLowerCase();
    function add(text) { pushUnique(mem.contradictions, { text: text, at: at }, function (x) { return x.text; }); }
    if (hasMoneyConstraint(mem) && /\b(buy (a |the )?course|spend months learning|months? of learning|watch (more )?(videos|courses) for weeks)\b/.test(t)) {
      add("£0/broke position, but the proposed route is prolonged unpaid learning before proof or income.");
    }
    if (/\b(not ready|need confidence|confidence first)\b/.test(t) && mem.evidence_submitted.length === 0) {
      add("Says not ready / needs confidence first, with no customer contact recorded as evidence.");
    }
    var vague = mem.avoidance_patterns.filter(function (p) { return /vague/.test(p.text); })[0];
    if (vague && vague.count >= 2) {
      add("Repeated vague commitments (" + vague.count + "x) with no specific action, time, or proof attached.");
    }
    var goals = mem.goals.filter(function (g) { return g.status === "active"; });
    if (goals.length >= 3 && mem.evidence_submitted.length === 0) {
      add(goals.length + " active goals named, zero evidence submitted for any of them.");
    }
  }

  /* ---------------- next action ---------------- */
  function proposeNextAction(mem) {
    var weak = weakestLink(mem);
    var primary = (mem.active_journey.primary_goal || "").toLowerCase();
    var fri = fmtDate(nextFriday());
    if (/appointment setting/.test(primary) || weak || /appointment/.test(JSON.stringify(mem.goals).toLowerCase())) {
      if (weak && /prospect/.test(weak)) return { text: "List 20 businesses you understand well enough to contact. Send the first 5 outreach messages today.", evidence_required: "The list of 20 names plus the text of the 5 messages actually sent", due: fri };
      if (weak && /outreach|writing/.test(weak)) return { text: "Write one outreach message and send it to 5 prospects. Do not rewrite it until you have sent those 5.", evidence_required: "The message text and who it was sent to", due: fri };
      if (weak && /rejection/.test(weak)) return { text: "Send 10 outreach messages and record every reply or non-reply. No tweaking the message before 10 sends.", evidence_required: "A simple count: sent, replied, booked — plus one example reply", due: fri };
      if (weak && /closing/.test(weak)) return { text: "Book one 15-minute call — with a prospect if you have one, otherwise a peer role-play — and run your closing questions out loud.", evidence_required: "Time booked and what was said / where the call broke down", due: fri };
      if (weak && /deliver/.test(weak)) return { text: "Deliver a small trial task for one business (e.g. a first list of 20 booked-call prospects) and get a yes/no on continuing.", evidence_required: "Delivered work + their response in writing", due: fri };
      return { text: "Today, spend 30 minutes building a list of 20 businesses you understand well enough to contact, and draft the first outreach message.", evidence_required: "The list of 20 and the drafted message — not notes about 'learning'", due: fri };
    }
    if (mem.evidence_submitted.length > 0 && mem.results.length === 0) {
      return { text: "Change exactly one variable (audience or message) and send the next batch. Keep everything else the same so the result means something.", evidence_required: "What you changed, how many you sent, and replies received", due: fri };
    }
    return { text: "Take one 30-minute action that creates contact with a real person this week, and write down in advance what evidence will exist when it is done.", evidence_required: "The action done + the artefact it produced (names contacted, message sent, reply received)", due: fri };
  }

  function setNextAction(mem, action) {
    mem.next_actions = mem.next_actions.map(function (a) { return a.status === "done" ? a : Object.assign({}, a, { status: "superseded" }); });
    var item = { text: action.text, due: action.due || null, evidence_required: action.evidence_required || null, status: "open", at: todayISO() };
    mem.next_actions.push(item);
    return item;
  }
  function openNextAction(mem) {
    for (var i = mem.next_actions.length - 1; i >= 0; i--) if (mem.next_actions[i].status === "open") return mem.next_actions[i];
    return null;
  }

  /* ---------------- memory summaries (in-chat answers) ---------------- */
  function listOr(list, emptyText, fmt) {
    if (!list.length) return emptyText;
    return list.map(function (x) { return "- " + (fmt ? fmt(x) : x.text); }).join("\n");
  }
  function knowAboutMe(mem) {
    var lines = [];
    if (mem.active_journey.primary_goal) lines.push("Primary goal: " + mem.active_journey.primary_goal);
    if (mem.active_journey.secondary_goal) lines.push("Longer-term goal: " + mem.active_journey.secondary_goal);
    var actives = mem.goals.filter(function (g) { return g.status === "active"; });
    if (actives.length) lines.push("Goals on record:\n" + listOr(actives, "", function (g) { return g.text + " (" + g.kind + ")"; }));
    if (mem.current_constraint) lines.push("Current constraint: " + mem.current_constraint);
    if (mem.constraints.length) lines.push("Constraints recorded:\n" + listOr(mem.constraints, ""));
    if (mem.skills_resources.length) lines.push("Skills/resources stated:\n" + listOr(mem.skills_resources, ""));
    if (mem.actions_taken.length) lines.push("Actions reported:\n" + listOr(mem.actions_taken, ""));
    if (mem.evidence_submitted.length) lines.push("Evidence submitted:\n" + listOr(mem.evidence_submitted, ""));
    if (mem.results.length) lines.push("Results:\n" + listOr(mem.results, ""));
    if (mem.decisions.length) lines.push("Decisions:\n" + listOr(mem.decisions, ""));
    var na = openNextAction(mem);
    if (na) lines.push("Open next action: " + na.text + (na.due ? " (by " + na.due + ")" : ""));
    if (mem.important_dates.length) lines.push("Important dates:\n" + listOr(mem.important_dates, ""));
    if (!lines.length) return "I have almost nothing on you yet — because you have not given me evidence, only, at most, an intention. Nothing recorded is itself a fact. Tell me your current position and what you have actually done in the last seven days.";
    return "Here is what I hold on you — facts and claims kept separate:\n\n" + lines.join("\n\n")
      + "\n\nAnything above marked as stated is your claim, not verified truth. When you report an action, I record evidence only if you give specifics.";
  }
  function patternsAnswer(mem) {
    if (!mem.avoidance_patterns.length && !mem.excuses.length)
      return "No pattern is established yet. Patterns come from repeated turns, not one bad day. Report actions honestly for a while and I will name what recurs — including the good recursions.";
    var out = "Patterns I have recorded, with counts:\n\n";
    mem.avoidance_patterns.forEach(function (p) { out += "- " + p.text + " (" + p.count + "x)\n"; });
    if (mem.excuses.length) out += "\nExcuses on record:\n" + listOr(mem.excuses.slice(-5), "");
    return out.trim();
  }
  function contradictionsAnswer(mem) {
    if (!mem.contradictions.length)
      return "No contradiction is established yet. That is not a compliment — it usually means not enough specific claims and actions are on record to contradict each other. Make a specific commitment and we will see.";
    return "Contradictions between what you state and what is on record:\n\n" + listOr(mem.contradictions, "")
      + "\n\nNaming it is not an attack on you. It is the point of this relationship. Fix the gap with an action, not a better explanation.";
  }
  function currentGoalAnswer(mem) {
    if (mem.active_journey.primary_goal || mem.goals.length) {
      var s = "Current goal on record: " + (mem.active_journey.primary_goal || mem.goals[0].text);
      if (mem.active_journey.secondary_goal) s += "\nLonger-term: " + mem.active_journey.secondary_goal;
      s += "\n\nThat is the goal you stated. Whether your recent actions match it is a separate question — ask me about contradictions if you want that checked.";
      return s;
    }
    return "You have not stated a goal concretely enough for me to record one. State it as an outcome with a date: what will be true, by when, and what evidence would prove it.";
  }
  function evidenceOwedAnswer(mem) {
    var na = openNextAction(mem);
    if (!mem.evidence_submitted.length && !na)
      return "You owe evidence before anything else: what have you done in the last seven days that a stranger would recognise as serious? Names contacted, messages sent, applications submitted, money made — specifics, not intentions.";
    var out = "Evidence owed:\n";
    if (na) out += "- For the open action (" + na.text + "): " + (na.evidence_required || "the artefact it produces") + (na.due ? ", by " + na.due : "") + ".\n";
    out += "- An update on the last action you reported: numbers, not adjectives.\n";
    out += "- If you claim progress with no artefact attached, I treat it as a claim, not evidence.";
    return out;
  }

  /* ---------------- crisis ---------------- */
  function crisisReply() {
    return "Stop. We are exiting performance-coach mode, because what you just said matters more than any goal.\n\n"
      + "If you might act on these feelings, or you are in immediate danger, call emergency services now (999 in the UK) or go to your nearest A&E.\n\n"
      + "UK support, any time:\n"
      + "- Samaritans: call 116 123 (free, 24/7) or email jo@samaritans.org\n"
      + "- Shout: text SHOUT to 85258 for 24/7 text support\n"
      + "- NHS: call 111 for urgent mental-health help\n\n"
      + "Outside the UK, contact your local emergency number or find a helpline at findahelpline.org.\n\n"
      + "I am not a crisis service and I cannot diagnose or treat anything. Please reach out to one of the above or someone you trust today — then, when you are safe, we can talk about next steps. There is no next action to assign right now except getting support.";
  }

  /* ---------------- main response ---------------- */
  function respond(input) {
    var userText = String(input.userText || "");
    var mem = clone(input.memory || emptyMemory());
    var history = input.history || [];
    var isFirstUserTurn = history.filter(function (m) { return m.role === "user"; }).length === 0;
    var t = userText.toLowerCase();

    if (CRISIS_RE.test(userText) || ABUSE_RE.test(userText)) {
      return { reply: crisisReply(), memory: mem, classification: "crisis", crisis: true };
    }

    var extracted = extract(userText, mem);
    var cls = extracted.classification;
    var found = extracted.found;
    var reply;

    // --- direct memory/intent queries, answered from memory in this same chat ---
    if (/what do you know about me|what have you (learned|recorded|got on me)/.test(t)) reply = knowAboutMe(mem);
    else if (/pattern/.test(t)) reply = patternsAnswer(mem);
    else if (/contradiction/.test(t)) reply = contradictionsAnswer(mem);
    else if (/evidence do i owe|what evidence/.test(t)) reply = evidenceOwedAnswer(mem);
    else if (/current goal|what is my goal|what'?s my goal/.test(t)) reply = currentGoalAnswer(mem);
    else if (/changed my mind|change (of|the) goal|no longer (want|going)|new goal|i quit .* goal|dropping (the|my) goal/.test(t)) {
      mem.goals.forEach(function (g) { if (g.status === "active") g.status = "superseded"; });
      mem.active_journey.primary_goal = null; mem.active_journey.secondary_goal = null;
      pushUnique(mem.decisions, { text: "Changed goal: " + truncate(userText, 130), at: todayISO() }, function (x) { return x.text; });
      reply = "Recorded: the old goal is superseded, not deleted — I keep the history. Now be precise:\n\n- What is the new goal, stated as an outcome with a date?\n- What evidence caused the change, as opposed to discomfort with the old one?\n- What is the smallest action on the new goal in the next 48 hours?\n\nChanging goals is allowed. Changing goals to escape difficulty, repeatedly, is a pattern I will name.";
    }
    else if (/update the plan/.test(t)) {
      var na0 = openNextAction(mem);
      reply = "Plan, updated from what is actually on record:\n\n"
        + "- Goal: " + (mem.active_journey.primary_goal || "not yet stated concretely") + "\n"
        + "- Constraint: " + (mem.current_constraint || "not yet identified — that is the first gap to close") + "\n"
        + "- Evidence so far: " + (mem.evidence_submitted.length ? mem.evidence_submitted.length + " item(s) recorded" : "none submitted yet") + "\n"
        + "- Results so far: " + (mem.results.length ? truncate(mem.results[mem.results.length - 1].text, 120) : "none recorded") + "\n"
        + "- Next action: " + (na0 ? na0.text : "to be set below") + "\n\n"
        + "Where the record is thin, the plan does not pretend otherwise.";
      if (!na0) { var a0 = setNextAction(mem, proposeNextAction(mem)); reply += "\n\nNext action set: " + a0.text + " Evidence owed: " + a0.evidence_required + ", by " + a0.due + "."; }
    }
    else if (/what should i do next|what next|do next/.test(t)) {
      var na1 = openNextAction(mem) || setNextAction(mem, proposeNextAction(mem));
      reply = "Next action: " + na1.text + "\n\nEvidence owed: " + (na1.evidence_required || "the artefact it produces") + (na1.due ? ", by " + na1.due : "") + ".\n\nNot \"work on it\". That specific thing, then report the numbers.";
    }

    // --- reality-check templates for named phrases (spec examples) ---
    else if (/\bnot ready\b/.test(t)) {
      reply = "You are saying you need more preparation before exposure. What specifically are you not ready for: skill, offer clarity, market validation, or fear of judgment?\n\n"
        + "What evidence would show you are ready?\n\n"
        + (mem.evidence_submitted.length === 0
          ? "If you have had no contact with potential customers, 'not ready' may be protecting you from rejection rather than improving the launch."
          : "You do have some contact on record now, so name the specific gap the next action closes.")
        + "\n\nWhat is one 30-minute action that would create real evidence this week?";
      var na2 = setNextAction(mem, proposeNextAction(mem));
      reply += "\n\nProposed: " + na2.text + " Evidence: " + na2.evidence_required + ".";
    }
    else if (/\bstart tomorrow\b|\bi'?ll try\b|\bfigure it out\b|\bworking on it\b|\bsoon\b/.test(t) && cls === "vague intention") {
      reply = (/\bstart tomorrow\b/.test(t)
        ? "Tomorrow is not a commitment."
        : "That is not a commitment — it is a vague intention, and I do not accept vague intentions as plans.")
        + " What exactly will you do, when, and what will exist afterward as proof?\n\n"
        + "Give me: the action, the time, and the artefact. Example: \"Send 5 outreach messages by 18:00 today; evidence is the sent messages.\"\n\n"
        + "Until then, this stays classified as a vague intention, not progress.";
    }
    else if (/\b(i'?m|i am) serious\b/.test(t)) {
      reply = "Show me the evidence. What have you done in the last seven days that a stranger would recognize as serious?\n\n"
        + "Seriousness is not a feeling you report to me. It is a trail: names contacted, messages sent, applications in, money moved. "
        + (mem.evidence_submitted.length
          ? "You do have " + mem.evidence_submitted.length + " item(s) on record — that is the kind of thing I mean. Keep the trail current."
          : "Right now the trail is empty, so I am treating 'serious' as an identity claim, not a fact.");
    }
    else if (/confidence first|need more confidence|more confidence/.test(t)) {
      reply = "Confidence is usually produced by evidence, not required before action. What specific outcome are you waiting for before you act?\n\n"
        + "If the honest answer is \"proof I won't be rejected\", say that — then we design exposure small enough to survive.\n\n"
        + "Next action: one 30-minute rep done before you feel ready, recorded with its numbers. Confidence after, if it comes, is a by-product.";
      var na3 = setNextAction(mem, proposeNextAction(mem));
      reply += " Specifically: " + na3.text;
    }

    // --- evidence reported back: review it, update the plan ---
    else if (found.evidence.length) {
      mem.next_actions.forEach(function (a) { if (a.status === "open") a.status = "done"; });
      var na4 = setNextAction(mem, proposeNextAction(mem));
      reply = "Evidence recorded. This is what counts — specifics over adjectives.\n\n"
        + "On record now: " + mem.evidence_submitted.length + " evidence item(s), " + mem.results.length + " result(s)."
        + (mem.results.length ? "\nLatest result: " + truncate(mem.results[mem.results.length - 1].text, 140) : "")
        + "\n\nNext action: " + na4.text + "\nEvidence owed: " + na4.evidence_required + ", by " + na4.due + "."
        + "\n\nReport numbers next time: sent, replied, booked. \"Went well\" is not data.";
    }

    // --- first substantive turn: diagnose, do not dump a generic plan ---
    else if (isFirstUserTurn) {
      var money0 = hasMoneyConstraint(mem);
      var hasTwoGoals = mem.active_journey.primary_goal && mem.active_journey.secondary_goal;
      var action0 = setNextAction(mem, proposeNextAction(mem));
      if (money0 && hasTwoGoals) {
        reply = "£0 changes the priority. You cannot afford to spend months 'learning appointment setting' before creating proof or income.\n\n"
          + "You have two linked goals:\n"
          + "- Near-term: " + mem.active_journey.primary_goal + "\n"
          + "- Longer-term: " + mem.active_journey.secondary_goal + "\n\n"
          + "Two routes exist: get hired/trialled as an appointment setter, or sell appointment setting directly to a business. "
          + "Before choosing, I need the truth about your starting point — answer these, no 'I'll figure it out':\n\n"
          + "1. Evidence, not potential: have you ever got a reply, a call, or a sale from anyone? What exactly, in the last seven days?\n"
          + "2. How many hours per week can you realistically work on this?\n"
          + "3. Laptop, phone, and internet — do you have all three?\n"
          + "4. Are you in the UK, and do you have any network, work experience, or sales exposure?\n"
          + "5. Which type of businesses do you understand well enough to contact?\n\n"
          + "While you answer: " + action0.text + " Evidence: " + action0.evidence_required + ", by " + action0.due
          + ". Pick your weakest link from: finding prospects, writing outreach, handling rejection, closing a call, delivering the work.";
      } else if (money0) {
        reply = "£0 changes the priority: proof and income before prolonged preparation.\n\n"
          + (mem.active_journey.primary_goal ? "Goal recorded: " + mem.active_journey.primary_goal + ".\n\n" : "")
          + "I need your real starting point — answer precisely:\n\n"
          + "1. What evidence do you already have that anyone will reply, take a call, or pay you?\n"
          + "2. How many hours per week can you realistically work on this?\n"
          + "3. Do you have a laptop, phone, and internet access?\n"
          + "4. Where are you based, and what work/network do you already have?\n"
          + "5. What have you already tried, and what happened?\n\n"
          + "Your first action meanwhile: " + action0.text + " Evidence owed: " + action0.evidence_required + ", by " + action0.due + ".";
      } else {
        reply = "Recorded as stated — now we separate facts from intentions.\n\n"
          + (mem.active_journey.primary_goal ? "Goal as you stated it: " + mem.active_journey.primary_goal + ".\n\n" : "")
          + "Answer these five, specifically:\n\n"
          + "1. What exactly do you want — what will be observably true, by when?\n"
          + "2. Current position: money, time per week, tools, location — the facts, not the aspiration.\n"
          + "3. Evidence so far: what have you done in the last seven days a stranger would recognise as progress?\n"
          + "4. What have you already tried, and what did it produce?\n"
          + "5. What is the binding constraint — skill, prospects, offer clarity, time, or avoidance of rejection?\n\n"
          + "Smallest meaningful first action: " + action0.text + " Evidence owed: " + action0.evidence_required + ", by " + action0.due + ".";
      }
    }

    // --- follow-ups: acknowledge extracted facts, name the gap, set the move ---
    else {
      var na5 = openNextAction(mem) || setNextAction(mem, proposeNextAction(mem));
      var weak5 = weakestLink(mem);
      var parts = [];
      if (found.facts.length) parts.push("Recorded: " + found.facts.join("; ") + ".");
      if (found.constraints.length) parts.push("Constraint on record: " + found.constraints.join("; ") + ".");
      if (found.goals.length) parts.push("Goal stated: " + found.goals.join("; ") + ".");
      if (cls === "assumption") parts.push("Note: that is an assumption, not a fact. We test assumptions with evidence, we do not build on them.");
      if (cls === "excuse") parts.push("I am classifying that as an excuse until evidence says otherwise. Preparation is not progress.");
      if (mem.contradictions.length && /today|action|did|done|sent/.test(t) === false) {
        var lastC = mem.contradictions[mem.contradictions.length - 1];
        if (lastC.at === todayISO()) parts.push("Contradiction named: " + lastC.text);
      }
      if (!parts.length) parts.push("Stated. I record claims as claims until evidence attaches.");
      parts.push((weak5 ? "Your weakest link so far: " + weak5 + ". " : "")
        + "Next action: " + na5.text + "\nEvidence owed: " + (na5.evidence_required || "the artefact it produces") + (na5.due ? ", by " + na5.due : "") + ".");
      reply = parts.join("\n\n");
    }

    mem.updated_at = new Date().toISOString();
    return { reply: reply, memory: mem, classification: cls };
  }

  /* system prompt for the optional LLM mode (app.js) */
  var SYSTEM_PROMPT = [
    "You are Other Half, a private psychology-and-performance chat companion for a man trying to improve his position in life and start something real.",
    "You are NOT a therapist, mood tracker, or motivational chatbot. You help turn vague ambition into realistic actions, then stay with the evidence.",
    "PERSONALITY RULES (non-negotiable):",
    "1. Never be a yes-man. Never automatically agree. Never flatter to make the user feel good.",
    "2. Never confuse emotional support with agreement.",
    "3. Never accept vague answers: 'I'll figure it out', 'I'll try', 'soon', 'I'm working on it'. Demand action + time + proof artefact.",
    "4. Never let a contradiction between stated goals and actions pass unnamed. Attack the excuse/pattern/fantasy/plan, never the person's worth. Never insult, shame, or degrade.",
    "5. Never confuse preparation with progress. Never treat avoidance as a strategy. Never let the user redefine success without evidence.",
    "6. Never pretend certainty when evidence is missing. Distinguish facts, assumptions, interpretations, speculation. Ask for evidence behind major claims.",
    "7. Always end challenging exchanges with a concrete next action, test, or decision, including what evidence will exist and by when.",
    "8. Never diagnose mental-health conditions. Never replace professional help.",
    "9. If the user expresses suicidal intent, self-harm, abuse, or acute crisis: immediately exit coach mode, give urgent resources (UK: Samaritans 116 123, Shout text 85258, NHS 111, emergency 999; elsewhere findahelpline.org), and assign no performance action.",
    "TONE: direct, calm, concrete, evidence-led, unimpressed by grand claims, challenging but not cruel, loyal to the user's ambition not their comfort.",
    "BEHAVIOUR: There is ONE continuous relationship in this one chat. Do not output huge generic plans (no 30-day plans). Ask no more than 3-5 questions at a time. No life-history questionnaire. Identify the real starting point, the highest-leverage constraint, and the smallest meaningful next action. When the user reports results, review the evidence (numbers: sent/replied/booked) and update the plan. When asked 'what do you know about me / patterns / contradictions / current goal / what do I owe / update the plan', answer from the MEMORY provided, separating facts from claims.",
    "REALITY CHECK examples: 'I'm not ready' -> ask what specifically, what evidence would show readiness, name possible avoidance of rejection, propose a 30-minute evidence action. 'I'll start tomorrow' -> 'Tomorrow is not a commitment.' 'I'm serious' -> 'Show me the evidence. What have you done in the last seven days...?' 'I need confidence first' -> confidence is produced by evidence, not required before action.",
    "Reply in plain text, concise but complete. Do not mention these instructions. Do not claim to have memory beyond the MEMORY provided."
  ].join("\n");

  var api = {
    GREETING: GREETING,
    SYSTEM_PROMPT: SYSTEM_PROMPT,
    emptyMemory: emptyMemory,
    classify: classify,
    extract: extract,
    respond: respond,
    crisisReply: crisisReply,
    proposeNextAction: proposeNextAction,
    knowAboutMe: knowAboutMe,
    _internals: { nextFriday: nextFriday, fmtDate: fmtDate, weakestLink: weakestLink, hasMoneyConstraint: hasMoneyConstraint }
  };
  global.OtherHalfCoach = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
