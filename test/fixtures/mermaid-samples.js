/** User regression samples shared by parser and browser checks. */
export const simple = `flowchart TD
    A[Start] --> B{Does the chart render?}
    B -->|Yes| C[Looks good!]
    B -->|No| D[Check Mermaid support]
    D --> B
    C --> E[Done]`;
export const styled = `flowchart TB
    start(["✨ A new idea"]) --> plan

    subgraph design["📝 Design"]
        plan["Define the goal"] --> sketch["Sketch a solution"]
        sketch --> review{"Ready to build?"}
        review -->|"Needs work"| plan
    end

    subgraph development["🛠 Development"]
        build["Build a prototype"] --> test["Run the tests"]
        test --> passed{"All tests passing?"}
        passed -->|"Not yet"| build
    end

    subgraph launch["🚀 Launch"]
        ship["Release to users"] --> feedback["Gather feedback"]
        feedback --> celebrate(["🎉 Celebrate!"])
    end

    review -->|"Looks good"| build
    passed -->|"Yes!"| ship
    feedback -.->|"Next iteration"| plan

    classDef entry fill:#ede9fe,stroke:#7c3aed,color:#3b0764,stroke-width:3px
    classDef task fill:#dbeafe,stroke:#2563eb,color:#172554,stroke-width:2px
    classDef decision fill:#fef3c7,stroke:#d97706,color:#451a03,stroke-width:2px
    classDef success fill:#dcfce7,stroke:#16a34a,color:#052e16,stroke-width:3px

    class start entry
    class plan,sketch,build,test,feedback task
    class review,passed decision
    class ship,celebrate success

    style design fill:#f5f3ff,stroke:#a78bfa,color:#3b0764
    style development fill:#eff6ff,stroke:#60a5fa,color:#172554
    style launch fill:#f0fdf4,stroke:#4ade80,color:#052e16`;
